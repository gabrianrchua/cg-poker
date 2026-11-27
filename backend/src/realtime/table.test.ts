import { randomUUID } from 'node:crypto'
import { createServer, IncomingMessage, ServerResponse, type Server as HttpServer } from 'node:http'
import type { Socket } from 'node:net'
import { Duplex } from 'node:stream'

import {
  DEFAULT_MAX_PLAYERS, LobbyAcknowledgementSchema, MAX_PLAYERS, PublicRoomsSchema, RoomUpdateSchema,
  type BettingAction, type ClientToServerEvents, type LobbyCommandInput, type MatchSettings,
  type PublicRoom, type RoomSnapshot, type ServerToClientEvents,
} from '@cg-poker/shared'
import { Server } from 'socket.io'
import { expect, test } from 'vitest'

import { createDeck, type Card } from '../game-engine/index.js'
import { registerLobby } from './lobby.js'

// Use the real Socket.IO HTTP polling handler and serialized packets without opening a port.
async function request(server: HttpServer, method: string, sid?: string, body?: string): Promise<string> {
  const chunks: Buffer[] = []
  const stream = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk)
      done()
    },
  }) as Socket
  const req = new IncomingMessage(stream)
  req.method = method
  req.url = `/socket.io/?EIO=4&transport=polling${sid ? `&sid=${sid}` : ''}`
  req.httpVersionMajor = 1
  req.httpVersionMinor = 1
  req.headers = { host: 'localhost', 'content-type': 'text/plain; charset=UTF-8' }
  req.complete = true
  const response = new ServerResponse(req)
  response.assignSocket(stream)
  const finished = new Promise<void>((resolve) => response.on('finish', resolve))
  server.emit('request', req, response)
  if (body) req.push(body)
  req.push(null)
  await finished
  expect(response.statusCode).toBe(200)
  const serialized = Buffer.concat(chunks).toString('utf8')
  return serialized.slice(serialized.indexOf('\r\n\r\n') + 4)
}

async function connect(server: HttpServer, credential?: string) {
  const open = await request(server, 'GET')
  expect(open[0]).toBe('0')
  const { sid } = JSON.parse(open.slice(1)) as { sid: string }
  let sequence = 0
  let snapshot: RoomSnapshot | null = null
  let publicRooms: PublicRoom[] | undefined
  let lastAck = 0

  async function poll() {
    const packets = (await request(server, 'GET', sid)).split('\x1e')
    for (const packet of packets) {
      if (!packet.startsWith('42')) continue
      const [event, payload] = JSON.parse(packet.slice(2)) as [string, unknown]
      if (event === 'lobby.rooms') publicRooms = PublicRoomsSchema.parse(payload)
      if (event !== 'room.snapshot') continue
      const update = RoomUpdateSchema.parse(payload)
      expect(update.sequence).toBeGreaterThan(sequence)
      if (snapshot && update.room?.code === snapshot.code) expect(update.room.revision).toBeGreaterThan(snapshot.revision)
      sequence = update.sequence
      snapshot = update.room
    }
    return packets
  }

  async function emitWithAck(event: 'command' | 'lobby.subscribe', ...args: unknown[]) {
    const id = ++lastAck
    const prefix = `43${id}`
    const payload = JSON.stringify([event, ...args])
    expect(await request(server, 'POST', sid, `42${id}${payload}`)).toBe('ok')
    let acknowledgement: string | undefined
    while (!acknowledgement) acknowledgement = (await poll()).find((packet) => packet.startsWith(prefix + '['))
    const [reply] = JSON.parse(acknowledgement.slice(prefix.length)) as [unknown]
    return reply
  }

  async function command(input: LobbyCommandInput | Record<string, unknown>, commandId = randomUUID()) {
    return LobbyAcknowledgementSchema.parse(await emitWithAck('command', { ...input, commandId }))
  }

  expect(await request(server, 'POST', sid, `40${JSON.stringify(credential ? { reconnectCredential: credential } : {})}`)).toBe('ok')
  const handshake = await poll()
  expect(handshake.some((packet) => packet.startsWith('40'))).toBe(true)
  let session = handshake.find((packet) => packet.startsWith('42["session.state",'))
  while (!session) session = (await poll()).find((packet) => packet.startsWith('42["session.state",'))
  const [, guest] = JSON.parse(session.slice(2)) as [string, unknown]
  expect(guest !== null).toBe(credential !== undefined)
  return {
    poll,
    command,
    publicRooms() {
      return publicRooms
    },
    async subscribe() {
      const rooms = await emitWithAck('lobby.subscribe')
      if (rooms === null) return null
      publicRooms = PublicRoomsSchema.parse(rooms)
      return publicRooms
    },
    async unsubscribe() {
      expect(await request(server, 'POST', sid, '42["lobby.unsubscribe"]')).toBe('ok')
    },
    async disconnect() {
      expect(await request(server, 'POST', sid, '41')).toBe('ok')
    },
    view() {
      if (!snapshot) throw new Error('Expected a room snapshot.')
      return snapshot
    },
  }
}

type Client = Awaited<ReturnType<typeof connect>>

async function bootstrap(client: Client, displayName: string): Promise<string> {
  const response = await client.command({ type: 'session.bootstrap', displayName })
  if (!response.ok || response.result.kind !== 'session') throw new Error('Expected a guest session.')
  return response.result.reconnectCredential
}

function playing(client: Client) {
  const room = client.view()
  if (room.stage !== 'playing') throw new Error('Expected an active hand.')
  return room
}

function turnTarget(room: ReturnType<typeof playing>) {
  return { code: room.code, handId: room.table.handId, turnId: room.table.turn.turnId }
}

function wireServer(dealDeck = createDeck) {
  const http = createServer()
  const io = new Server<ClientToServerEvents, ServerToClientEvents>(http, { serveClient: false, transports: ['polling'] })
  registerLobby(io, dealDeck)
  return {
    http,
    async close() {
      // Closing the simulated HTTP server has no listen handle to emit this event.
      await io.close()
      http.emit('close')
    },
  }
}

async function seatRoom(players: readonly Client[], watcher: Client, maxPlayers = DEFAULT_MAX_PLAYERS) {
  const [host, ...guests] = players
  expect((await host!.command({ type: 'room.create', maxPlayers })).ok).toBe(true)
  const { code } = host!.view()
  for (const player of guests) expect((await player.command({ type: 'room.enter', code, role: 'player' })).ok).toBe(true)
  expect((await watcher.command({ type: 'room.enter', code, role: 'spectator' })).ok).toBe(true)
  return code
}

async function startRoom(players: readonly Client[], watcher: Client, code: string, settings?: MatchSettings) {
  const [host, ...guests] = players
  await host!.poll()
  const target = { code, lobbyVersion: host!.view().lobbyVersion }
  for (const player of guests) expect((await player.command({ type: 'room.ready', ...target, ready: true })).ok).toBe(true)
  expect((await host!.command({ type: 'room.ready', ...target, ready: true, settings })).ok).toBe(true)
  for (const client of [...guests, watcher]) await client.poll()
}

async function deal(players: readonly Client[], watcher: Client, settings?: MatchSettings) {
  const code = await seatRoom(players, watcher)
  await startRoom(players, watcher, code, settings)
}

async function act(players: readonly Client[], watcher: Client, action: BettingAction) {
  const current = playing(watcher)
  const actor = players[current.table.turn.seatId]!
  expect(await actor.command({ type: 'table.act', ...turnTarget(current), action })).toMatchObject({ ok: true })
  await watcher.poll()
}

test('the public lobby updates live, respects host visibility, and removes completed matches', async () => {
  const server = wireServer()
  try {
    const [host, player, watcher, observer] = await Promise.all(Array.from({ length: 4 }, () => connect(server.http)))
    await bootstrap(host!, 'Sam')
    await bootstrap(player!, 'Lee')
    await bootstrap(watcher!, 'Alex')

    expect(await host!.command({ type: 'room.create' })).toMatchObject({ ok: true })
    const { code, visibility } = host!.view()
    expect(visibility).toBe('private')
    expect(await observer!.subscribe()).toEqual([])
    const join = { type: 'room.enter', code, role: 'player' } as const
    expect(await player!.command({ ...join, publicOnly: true })).toMatchObject({ ok: false, code: 'not-found' })
    expect(await player!.command(join)).toMatchObject({ ok: true })
    const publish = { type: 'room.set-visibility', code, visibility: 'public' } as const
    expect(await player!.command(publish)).toMatchObject({ ok: false, code: 'host-required' })
    expect(await host!.command(publish)).toMatchObject({ ok: true })

    const waiting = { code, hostName: 'Sam', stage: 'waiting', playerCount: 2, maxPlayers: 8, openSeatCount: 6, takeoverSeatCount: 0 }
    await observer!.poll()
    expect(observer!.publicRooms()).toEqual([waiting])
    const lobbyViewer = await connect(server.http)
    expect(await lobbyViewer.subscribe()).toEqual([waiting])
    const watch = { type: 'room.enter', code, role: 'spectator', publicOnly: true } as const
    expect(await watcher!.command(watch)).toMatchObject({ ok: true })
    expect(watcher!.view().self).toEqual({ role: 'spectator' })
    expect(await watcher!.command({ ...publish, visibility: 'private' })).toMatchObject({ ok: false, code: 'host-required' })

    const players = [host!, player!]
    await startRoom(players, watcher!, code)
    await observer!.poll()
    expect(observer!.publicRooms()).toEqual([{ ...waiting, stage: 'playing' }])
    const hide = { ...publish, visibility: 'private' } as const
    expect(await host!.command(hide)).toMatchObject({ ok: true })
    await observer!.poll()
    expect(observer!.publicRooms()).toEqual([])
    await bootstrap(observer!, 'Jo')
    expect(await observer!.command(watch)).toMatchObject({ ok: false, code: 'not-found' })

    expect(await host!.command(publish)).toMatchObject({ ok: true })
    await observer!.poll()
    expect(await observer!.command({ ...join, publicOnly: true })).toMatchObject({ ok: true })
    expect(observer!.view()).toMatchObject({ self: { role: 'spectator' }, lateSeating: { status: 'reserved' } })
    await lobbyViewer.poll()
    expect(lobbyViewer.publicRooms()).toEqual([{ ...waiting, stage: 'playing', playerCount: 3, openSeatCount: 5 }])
    expect(await observer!.command({ type: 'room.cancel-late-seat', code })).toMatchObject({ ok: true })

    await watcher!.poll()
    await act(players, watcher!, { kind: 'fold' })
    await lobbyViewer.poll()
    expect(lobbyViewer.publicRooms()).toEqual([{ ...waiting, stage: 'between-hands' }])
    expect(await player!.command({ type: 'room.leave', code })).toMatchObject({ ok: true })
    await watcher!.poll()
    expect(watcher!.view().stage).toBe('finished')
    await lobbyViewer.poll()
    expect(lobbyViewer.publicRooms()).toEqual([])
  } finally {
    await server.close()
  }
})

test('the directory stops updates after joining or unsubscribing and sends a fresh list on return', async () => {
  const server = wireServer()
  try {
    const host = await connect(server.http)
    await bootstrap(host, 'Sam')
    expect(await host.command({ type: 'room.create', visibility: 'public' })).toMatchObject({ ok: true })
    const { code } = host.view()
    const player = await connect(server.http)
    await bootstrap(player, 'Lee')
    expect(player.publicRooms()).toBeUndefined()

    const initial = { code, hostName: 'Sam', stage: 'waiting', playerCount: 1, maxPlayers: 8, openSeatCount: 7, takeoverSeatCount: 0 }
    expect(await player.subscribe()).toEqual([initial])
    expect(await player.command({ type: 'room.enter', code, role: 'player', publicOnly: true })).toMatchObject({ ok: true })
    expect(player.view().self).toMatchObject({ role: 'player' })
    expect(await player.subscribe()).toBeNull()
    const addBot = async () => {
      await host.poll()
      expect(await host.command({ type: 'room.add-bot', code, lobbyVersion: host.view().lobbyVersion })).toMatchObject({ ok: true })
    }
    await addBot()
    await player.poll()
    expect(player.publicRooms()).toEqual([initial])

    expect(await player.command({ type: 'room.leave', code, expectedRole: 'player' })).toMatchObject({ ok: true })
    expect(player.publicRooms()).toEqual([initial])
    const withBot = { ...initial, playerCount: 2, openSeatCount: 6, takeoverSeatCount: 1 }
    expect(await player.subscribe()).toEqual([withBot])

    await player.unsubscribe()
    await addBot()
    expect(await player.command({ type: 'room.inspect', code })).toMatchObject({ ok: true })
    expect(player.publicRooms()).toEqual([withBot])
    expect(await player.subscribe()).toEqual([{ ...initial, playerCount: 3, openSeatCount: 5, takeoverSeatCount: 2 }])
  } finally {
    await server.close()
  }
})

test('Socket.IO delivers only the owner’s cards and legal options until a contested reveal, including on reconnect', async () => {
  const openingCards: Card[] = [
    { rank: 14, suit: 'clubs' }, { rank: 6, suit: 'hearts' }, { rank: 2, suit: 'spades' },
    { rank: 9, suit: 'diamonds' }, { rank: 7, suit: 'hearts' }, { rank: 3, suit: 'spades' },
    { rank: 13, suit: 'diamonds' }, { rank: 8, suit: 'clubs' }, { rank: 10, suit: 'spades' }, { rank: 12, suit: 'hearts' },
    { rank: 5, suit: 'clubs' }, { rank: 9, suit: 'spades' }, { rank: 4, suit: 'diamonds' }, { rank: 11, suit: 'diamonds' },
  ]
  const deck = [...openingCards, ...createDeck().filter((card) =>
    !openingCards.some(({ rank, suit }) => card.rank === rank && card.suit === suit))]
  const server = wireServer(() => deck)
  try {
    const players = await Promise.all([connect(server.http), connect(server.http), connect(server.http)])
    const watcher = await connect(server.http)
    const credentials = await Promise.all(players.map((player, seatId) => bootstrap(player, `Player ${seatId}`)))
    await bootstrap(watcher, 'Watcher')
    await deal(players, watcher)
    const original = playing(watcher)
    const { seatId: foldingSeat } = original.table.turn
    const { bigBlindSeatId, smallBlindSeatId } = original.table.positions
    const publicBoard = original.table
    expect(publicBoard.board).toEqual([])
    expect(original.self).toEqual({ role: 'spectator' })
    const dealOrder = [smallBlindSeatId, bigBlindSeatId, foldingSeat]
    for (const [index, seatId] of dealOrder.entries()) {
      const view = playing(players[seatId]!)
      expect(view.table).toEqual(publicBoard)
      expect(view.self).toMatchObject({ role: 'player', seatId, holeCards: [deck[index], deck[index + 3]], category: null })
      if (view.self.role === 'player') expect(view.self.legalActions.length > 0).toBe(seatId === foldingSeat)
    }

    const target = turnTarget(original)
    const fold = { type: 'table.act', ...target, action: { kind: 'fold' } } as const
    expect(await watcher.command(fold)).toMatchObject({ ok: false, code: 'player-required' })
    expect(await players[bigBlindSeatId]!.command(fold)).toMatchObject({ ok: false, code: 'illegal-action' })
    const folder = players[foldingSeat]!
    expect(await folder.command({ ...fold, handId: target.handId + 1 })).toMatchObject({ ok: false, code: 'stale-turn' })
    expect(await folder.command({ ...fold, seatId: bigBlindSeatId })).toMatchObject({ ok: false, code: 'invalid-command' })
    expect(await folder.command({ ...fold, action: { kind: 'check' } })).toMatchObject({ ok: false, code: 'illegal-action' })
    const actionId = randomUUID()
    expect((await folder.command(fold, actionId)).ok).toBe(true)
    const afterFold = playing(folder)
    expect(await folder.command({ ...fold, action: { kind: 'call' } }, actionId)).toMatchObject({ ok: false, code: 'invalid-command' })
    expect((await folder.command(fold, actionId)).ok).toBe(true)
    expect(await folder.command(fold)).toMatchObject({ ok: false, code: 'stale-turn' })
    expect(playing(folder).revision).toBe(afterFold.revision)
    await watcher.poll()
    expect(playing(watcher).table).toMatchObject({
      turn: { seatId: smallBlindSeatId, turnId: target.turnId + 1 },
      lastAction: { seatId: foldingSeat, action: { kind: 'fold' } },
    })

    const old = players[smallBlindSeatId]!
    await old.poll()
    const replacement = await connect(server.http, credentials[smallBlindSeatId])
    expect(playing(replacement).self).toEqual(playing(old).self)
    expect(await old.poll()).toContain('41')
    players[smallBlindSeatId] = replacement
    await watcher.poll()
    expect(playing(watcher).self).toEqual({ role: 'spectator' })
    expect(playing(watcher).table.turn).toEqual(afterFold.table.turn)
    const call = {
      type: 'table.act', ...turnTarget(playing(replacement)), action: { kind: 'call' },
    } as const
    const callId = randomUUID()
    expect((await replacement.command(call, callId)).ok).toBe(true)
    const afterCall = playing(replacement)
    expect(afterCall.table.committedChips).toBe(20)
    expect((await replacement.command(call, callId)).ok).toBe(true)
    expect(playing(replacement)).toEqual(afterCall)
    await watcher.poll()

    const categories = {
      flop: ['high-card', 'high-card'],
      turn: ['one-pair', 'straight'],
      river: ['straight', 'straight'],
    } as const
    while (watcher.view().stage === 'playing') {
      const current = playing(watcher)
      const { street } = current.table
      if (street !== 'preflop') {
        for (const [index, seatId] of [smallBlindSeatId, bigBlindSeatId].entries()) {
          const player = players[seatId]!
          if (player.view().revision < current.revision) await player.poll()
          expect(playing(player).self).toMatchObject({ category: categories[street][index] })
        }
        expect(current.self).toEqual({ role: 'spectator' })
      }
      const actor = players[current.table.turn.seatId]!
      expect((await actor.command({ type: 'table.act', ...turnTarget(current), action: { kind: 'check' } })).ok).toBe(true)
      await watcher.poll()
    }

    const result = watcher.view()
    expect(result.stage).toBe('between-hands')
    if (result.stage !== 'between-hands') throw new Error('Expected a settled hand.')
    expect(result.table.board).toEqual([deck[7], deck[8], deck[9], deck[11], deck[13]])
    expect(result.table.result).toMatchObject({
      kind: 'showdown',
      revealed: [
        { seatId: smallBlindSeatId, holeCards: [deck[0], deck[3]] },
        { seatId: bigBlindSeatId, holeCards: [deck[1], deck[4]] },
      ],
    })
    expect(result.self).toEqual({ role: 'spectator' })
    expect(result.table.pots[0]?.chips).toBe(20)
    expect(result.table.players.reduce((chips, player) => chips + player.stack, 0)).toBe(3000)
    for (const player of players) {
      if (player.view().stage === 'playing') await player.poll()
      expect(player.view()).toMatchObject({ stage: 'between-hands', table: result.table, self: { legalActions: [] } })
    }

    const restored = await connect(server.http, credentials[foldingSeat])
    expect(restored.view().self).toEqual({
      role: 'player', seatId: foldingSeat, holeCards: [deck[2], deck[5]], category: 'straight', legalActions: [],
    })
    expect(restored.view()).toMatchObject({ table: result.table })
  } finally {
    await server.close()
  }
})

test('Socket.IO hides the cards of an uncontested winner from a spectator and a late arrival', async () => {
  const server = wireServer()
  try {
    const players = await Promise.all([connect(server.http), connect(server.http)])
    const watcher = await connect(server.http)
    await Promise.all(players.map((player, seatId) => bootstrap(player, `Player ${seatId}`)))
    await bootstrap(watcher, 'Watcher')
    await deal(players, watcher)
    const initial = playing(watcher)
    const actor = players[initial.table.turn.seatId]!
    const { code } = initial

    expect(await actor.command({ type: 'table.deal-next', code, handId: initial.table.handId })).toMatchObject({ ok: false, code: 'hand-in-progress' })
    expect((await actor.command({ type: 'table.act', ...turnTarget(initial), action: { kind: 'fold' } })).ok).toBe(true)
    await watcher.poll()
    const result = watcher.view()
    expect(result).toMatchObject({
      stage: 'between-hands',
      self: { role: 'spectator' },
      table: {
        board: [],
        result: { kind: 'uncontested', winnerSeatId: initial.table.positions.bigBlindSeatId },
        pots: [{ chips: 10 }],
        refund: { seatId: initial.table.positions.bigBlindSeatId, chips: 5 },
      },
    })
    const late = await connect(server.http)
    await bootstrap(late, 'Late arrival')
    expect((await late.command({ type: 'room.enter', code, role: 'player' })).ok).toBe(true)
    if (result.stage !== 'between-hands') throw new Error('Expected a settled hand.')
    expect(late.view()).toMatchObject({
      stage: 'between-hands', self: { role: 'player', seatId: 2, holeCards: null }, table: result.table,
      match: { totalChips: 3000, lateEntries: [{ seatId: 2, chips: 1000, afterHandId: 1 }] },
    })
    expect((await late.command({ type: 'table.deal-next', code, handId: 1 })).ok).toBe(true)
    expect(playing(late)).toMatchObject({ self: { role: 'player', seatId: 2, holeCards: expect.any(Array) }, table: { handId: 2 } })
  } finally {
    await server.close()
  }
})

async function tableGuests(server: HttpServer, count: number) {
  const players = await Promise.all(Array.from({ length: count }, () => connect(server)))
  const watcher = await connect(server)
  await Promise.all(players.map((player, seatId) => bootstrap(player, `Player ${seatId}`)))
  await bootstrap(watcher, 'Watcher')
  return { players, watcher }
}

test('a timed bot action reaches the host and spectator through the live table snapshots', async () => {
  const server = wireServer()
  try {
    const { players, watcher } = await tableGuests(server.http, 1)
    const [host] = players
    const code = await seatRoom(players, watcher)
    expect(await host!.command({ type: 'room.add-bot', code, lobbyVersion: host!.view().lobbyVersion })).toMatchObject({ ok: true })
    const target = { code, lobbyVersion: host!.view().lobbyVersion }
    expect(await host!.command({ type: 'room.ready', ...target, ready: true })).toMatchObject({ ok: true })
    await watcher.poll()

    const first = watcher.view()
    if (first.stage === 'playing' && first.table.turn.seatId === 0 && first.table.lastAction === null) {
      expect(await host!.command({ type: 'table.act', ...turnTarget(first), action: { kind: 'call' } })).toMatchObject({ ok: true })
    }
    let observed = watcher.view()
    while (observed.stage === 'playing' && observed.table.lastAction?.seatId !== 1) {
      await watcher.poll()
      observed = watcher.view()
    }
    expect(observed).toMatchObject({
      self: { role: 'spectator' },
      table: {
        lastAction: { seatId: 1 },
        players: [{ kind: 'human' }, { kind: 'bot', displayName: 'Bot 1', reconnectUntil: null }],
      },
    })
    let hostView = host!.view()
    while (hostView.stage === 'playing' && hostView.table.lastAction?.seatId !== 1) {
      await host!.poll()
      hostView = host!.view()
    }
    expect(hostView).toMatchObject({ self: { role: 'player', seatId: 0 }, table: { lastAction: { seatId: 1 } } })
  } finally {
    await server.close()
  }
})

test('a Socket.IO disconnect can be replaced and taken over without sending the previous hole cards', async () => {
  const server = wireServer()
  try {
    const { players, watcher } = await tableGuests(server.http, 2)
    const code = await seatRoom(players, watcher)
    await startRoom(players, watcher, code)
    const { seatId } = playing(watcher).table.turn
    const disconnected = players[seatId]!
    const remaining = players.find((player) => player !== disconnected)!
    await disconnected.disconnect()
    await watcher.poll()
    const target = watcher.view().seats.find((seat) => seat.seatId === seatId)!
    expect(target.reconnectUntil).toEqual(expect.any(Number))
    expect(await remaining.command({
      type: 'room.propose-replacement', code, seatId, reconnectUntil: target.reconnectUntil!,
    })).toMatchObject({ ok: true })
    expect(await watcher.command({ type: 'room.takeover', code, seatId })).toMatchObject({ ok: true })

    let room = watcher.view()
    while (room.stage === 'playing') {
      expect(room.self).toEqual({ role: 'spectator' })
      await watcher.poll()
      room = watcher.view()
    }
    expect(room).toMatchObject({ stage: 'between-hands', self: { role: 'player', seatId, holeCards: null }, takeovers: [] })
    expect(await watcher.command({ type: 'table.deal-next', code, handId: 1 })).toMatchObject({ ok: true })
    expect(playing(watcher)).toMatchObject({ self: { role: 'player', seatId, holeCards: expect.any(Array) }, table: { handId: 2 } })
  } finally {
    await server.close()
  }
})

test('two players finish a match by elimination and the watcher sees the same result', async () => {
  const openingCards: readonly Card[] = [
    { rank: 14, suit: 'clubs' }, { rank: 13, suit: 'hearts' },
    { rank: 14, suit: 'diamonds' }, { rank: 13, suit: 'spades' },
    { rank: 4, suit: 'clubs' }, { rank: 2, suit: 'clubs' },
    { rank: 5, suit: 'diamonds' }, { rank: 7, suit: 'hearts' },
    { rank: 6, suit: 'clubs' }, { rank: 9, suit: 'spades' },
    { rank: 8, suit: 'clubs' }, { rank: 11, suit: 'clubs' },
  ]
  const server = wireServer(() => [
    ...openingCards,
    ...createDeck().filter((card) => !openingCards.some(({ rank, suit }) => card.rank === rank && card.suit === suit)),
  ])
  try {
    const { players, watcher } = await tableGuests(server.http, 2)
    await deal(players, watcher, { startingStack: 2, smallBlind: 1, bigBlind: 2 })
    const { bigBlindSeatId: winner, smallBlindSeatId: loser } = playing(watcher).table.positions
    await act(players, watcher, { kind: 'call' })
    const result = watcher.view()
    if (result.stage !== 'finished') throw new Error('Expected a finished match.')
    expect(result).toMatchObject({
      stage: 'finished',
      outcome: { kind: 'winner', seatId: winner },
      match: { totalChips: 4, retiredChips: 0, exits: [{ seatId: loser, reason: 'busted' }] },
      table: { result: { kind: 'showdown' }, pots: [{ chips: 4, awards: [{ seatId: winner, chips: 4 }] }] },
    })
    await players[winner]!.poll()
    expect(players[winner]!.view()).toMatchObject({ table: result.table, self: { role: 'player' } })
    expect(players[loser]!.view()).toEqual(result)
  } finally {
    await server.close()
  }
})

test('a three-way all-in pays the side pot only to eligible seats and returns the excess', async () => {
  const server = wireServer()
  try {
    const { players, watcher } = await tableGuests(server.http, 3)
    await deal(players, watcher)
    const initial = playing(watcher)
    const { smallBlindSeatId: short, bigBlindSeatId: deep } = initial.table.positions
    await act(players, watcher, { kind: 'fold' })
    await act(players, watcher, { kind: 'fold' })
    expect(await players[short]!.command({ type: 'table.deal-next', code: initial.code, handId: initial.table.handId }))
      .toMatchObject({ ok: true })
    await watcher.poll()
    expect(playing(watcher).table.turn.seatId).toBe(short)
    for (let turn = 0; turn < players.length; turn++) await act(players, watcher, { kind: 'all-in' })
    const result = watcher.view()
    if (result.stage !== 'between-hands' && result.stage !== 'finished') throw new Error('Expected a settled hand.')
    const [main, side] = result.table.pots
    expect(result.table.pots).toHaveLength(2)
    expect(main).toMatchObject({ chips: 2985, eligibleSeatIds: expect.arrayContaining([0, 1, 2]) })
    expect(side).toMatchObject({ chips: 10, eligibleSeatIds: expect.not.arrayContaining([short]) })
    expect(side?.eligibleSeatIds).toHaveLength(2)
    for (const pot of result.table.pots) {
      expect(pot.awards.map(({ seatId }) => seatId).every((seatId) => pot.eligibleSeatIds.includes(seatId))).toBe(true)
      expect(pot.awards.reduce((sum, { chips }) => sum + chips, 0)).toBe(pot.chips)
    }
    expect(result.table.refund).toEqual({ seatId: deep, chips: 5 })
    expect(result.table.board).toHaveLength(5)
    expect(result.table.players.reduce((sum, { stack }) => sum + stack, 0)).toBe(3000)
    for (const player of players) {
      if (player.view().revision < result.revision) await player.poll()
      expect(player.view()).toMatchObject({ table: result.table })
    }
  } finally {
    await server.close()
  }
})

test('a sixteen-seat table deals distinct cards through showdown and keeps an extra guest watching', async () => {
  const server = wireServer()
  try {
    const { players, watcher } = await tableGuests(server.http, MAX_PLAYERS)
    const code = await seatRoom(players, watcher, MAX_PLAYERS)
    expect(await watcher.command({ type: 'room.inspect', code }))
      .toMatchObject({ ok: true, result: { entry: { playerCount: MAX_PLAYERS, maxPlayers: MAX_PLAYERS, stage: 'waiting' } } })
    expect(await watcher.command({ type: 'room.enter', code, role: 'player' })).toMatchObject({ ok: false, code: 'room-full' })
    await startRoom(players, watcher, code)
    const initial = playing(watcher)
    expect(initial.self).toEqual({ role: 'spectator' })
    expect(initial.table.players).toHaveLength(MAX_PLAYERS)
    const cards = new Set<string>()
    for (const [seatId, player] of players.entries()) {
      const { self, table } = playing(player)
      expect(table).toEqual(initial.table)
      if (self.role !== 'player') throw new Error('Expected a seated player.')
      expect(self.seatId).toBe(seatId)
      expect(self.legalActions.length > 0).toBe(seatId === table.turn.seatId)
      for (const card of self.holeCards) cards.add(`${card.rank}:${card.suit}`)
    }
    expect(cards.size).toBe(2 * MAX_PLAYERS)
    await act(players, watcher, { kind: 'all-in' })
    expect(playing(watcher).table.turn.seatId).toBe((initial.table.turn.seatId + 1) % players.length)
    for (let index = 1; index < MAX_PLAYERS; index++) await act(players, watcher, { kind: 'call' })
    const settled = watcher.view()
    if (settled.stage !== 'between-hands' && settled.stage !== 'finished') throw new Error('Expected a settled hand.')
    expect(settled.table.board).toHaveLength(5)
    for (const card of settled.table.board) cards.add(`${card.rank}:${card.suit}`)
    expect(cards.size).toBe(2 * MAX_PLAYERS + 5)
    expect(settled.table.result.kind).toBe('showdown')
    if (settled.table.result.kind === 'showdown') expect(settled.table.result.revealed).toHaveLength(MAX_PLAYERS)
    expect(settled.table.players.reduce((sum, { stack }) => sum + stack, 0)).toBe(settled.match.totalChips)
  } finally {
    await server.close()
  }
})
