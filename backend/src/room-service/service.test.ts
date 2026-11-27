import { randomUUID } from 'node:crypto'

import {
  LobbyCommandSchema, RoomSnapshotSchema, type BettingAction, type LobbyCommandInput, type RoomSnapshot,
} from '@cg-poker/shared'
import { afterEach, expect, test, vi } from 'vitest'

import { createDeck, type Card } from '../game-engine/index.js'
import { LobbyService } from './service.js'
import * as views from './views.js'

function createLobby(dealDeck = createDeck) {
  const snapshots = new Map<string, RoomSnapshot | null>()
  const lobby = new LobbyService((connection, snapshot) => {
    snapshots.set(connection, RoomSnapshotSchema.nullable().parse(snapshot))
  }, { dealDeck, chooseButton: () => 0 })

  function send(connection: string, input: LobbyCommandInput, commandId = randomUUID()) {
    const command = LobbyCommandSchema.parse({ ...input, commandId })
    return lobby.command(connection, command)
  }

  function guest(connection: string, displayName = connection) {
    const reply = send(connection, { type: 'session.bootstrap', displayName })
    if (!reply.ok || reply.result.kind !== 'session') throw new Error('Expected a guest session')
    return reply.result.reconnectCredential
  }

  function view(connection = 'host') {
    const room = snapshots.get(connection)
    if (!room) throw new Error('Expected a lobby snapshot')
    return room
  }

  return { lobby, snapshots, send, guest, view }
}

function createMatch(seatCount: number, dealDeck?: typeof createDeck) {
  const fixture = createLobby(dealDeck)
  const { lobby, guest, send, view } = fixture
  const seats = Array.from({ length: seatCount }, (_, seatId) => `player-${seatId}`)
  const credentials = seats.map((name) => guest(name))
  guest('watcher')
  send(seats[0]!, { type: 'room.create' })
  const { code } = view(seats[0])
  for (const connection of seats.slice(1)) send(connection, { type: 'room.enter', code, role: 'player' })
  send('watcher', { type: 'room.enter', code, role: 'spectator' })
  const target = { code, lobbyVersion: view('watcher').lobbyVersion }
  const settings = { startingStack: 100, smallBlind: 5, bigBlind: 10 }
  send(seats[0]!, { type: 'room.settings', ...target, settings })
  const changed = { code, lobbyVersion: view('watcher').lobbyVersion }
  for (const connection of seats) expect(send(connection, { type: 'room.ready', ...changed, ready: true }).ok).toBe(true)

  function table(connection = 'watcher') {
    const room = view(connection)
    if (room.stage === 'waiting') throw new Error('Expected a match.')
    const newStacks = room.seats.reduce((total, seat) => total + (seat.nextHandStack ?? 0), 0)
    const stacks = room.table.players.reduce((total, player) => total + player.stack, newStacks)
    const committed = room.stage === 'playing' ? room.table.committedChips : 0
    expect(stacks + committed + room.match.retiredChips).toBe(room.match.totalChips)
    return room
  }

  function turn() {
    const room = table()
    if (room.stage !== 'playing') throw new Error('Expected a betting turn.')
    return { handId: room.table.handId, ...room.table.turn }
  }

  function act(seatId: number, action: BettingAction, connection = seats[seatId]!) {
    const { handId, turnId, seatId: actor } = turn()
    expect(actor).toBe(seatId)
    expect(send(connection, { type: 'table.act', code, handId, turnId, action })).toMatchObject({ ok: true })
  }

  function checkDown() {
    while (table().stage === 'playing') act(turn().seatId, { kind: 'check' })
  }

  function next(connection: string) {
    return send(connection, { type: 'table.deal-next', code, handId: table().table.handId })
  }

  return { ...fixture, lobby, code, seats, credentials, table, turn, act, checkDown, next }
}

afterEach(() => vi.useRealTimers())

test('adding a spectator counts connected viewers and builds the shared table once', () => {
  const prepare = vi.spyOn(views, 'prepareRoomSnapshot')
  const { lobby, code, guest, send, table } = createMatch(2)
  try {
    const disconnected = table()
    lobby.disconnect('watcher')
    const spectators = Array.from({ length: 8 }, (_, index) => `spectator-${index}`)
    const watch = { type: 'room.enter', code, role: 'spectator' } as const
    for (const name of spectators.slice(0, -1)) {
      guest(name)
      expect(send(name, watch).ok).toBe(true)
    }
    const reserver = spectators[0]!
    expect(send(reserver, { ...watch, role: 'player' }).ok).toBe(true)

    const [room] = prepare.mock.lastCall!
    const iterate = vi.spyOn(room.spectators, Symbol.iterator)
    try {
      prepare.mockClear()
      const newSpectator = spectators.at(-1)!
      guest(newSpectator)
      expect(send(newSpectator, watch).ok).toBe(true)
      expect(iterate).toHaveBeenCalledTimes(1)
      expect(prepare).toHaveBeenCalledTimes(1)
      expect(prepare).toHaveBeenCalledWith(room, spectators.length)

      const snapshot = table(newSpectator)
      const shared = { revision: snapshot.revision, spectatorCount: spectators.length, table: snapshot.table }
      for (const spectator of spectators) {
        const received = table(spectator)
        expect(received).toMatchObject(shared)
        expect(received.self).toEqual({ role: 'spectator' })
      }
      expect(table(reserver).lateSeating).toMatchObject({ status: 'reserved' })
      expect(snapshot.lateSeating).toMatchObject({ status: 'open' })
      const deck = createDeck()
      expect(table('player-0')).toMatchObject({
        ...shared,
        self: { role: 'player', seatId: 0, holeCards: [deck[1], deck[3]], legalActions: expect.arrayContaining([{ kind: 'fold' }]) },
      })
      expect(table('player-1')).toMatchObject({
        ...shared,
        self: { role: 'player', seatId: 1, holeCards: [deck[0], deck[2]], legalActions: [] },
      })
      expect(table()).toBe(disconnected)
    } finally {
      iterate.mockRestore()
    }
  } finally {
    prepare.mockRestore()
    lobby.dispose()
  }
})

test('the last ready command saves the host’s settings and deals once without resetting other players', () => {
  const { lobby, send, guest, view } = createLobby()
  try {
    const hostCredential = guest('host', 'Sam')
    guest('player', 'Lee')
    const spectatorCredential = guest('watcher', 'Alex')
    expect(send('host', { type: 'room.create' }).ok).toBe(true)
    const { code } = view()
    expect(send('watcher', { type: 'room.inspect', code: code.toLowerCase() })).toEqual({
      ok: true,
      result: { kind: 'room-entry', entry: {
        code, stage: 'waiting', playerCount: 1, maxPlayers: 8, takeoverSeats: [], lateSeating: null,
        seats: [{ seatId: 0, displayName: 'Sam', kind: 'human' }],
      } },
    })

    expect(send('player', { type: 'room.enter', code, role: 'player' }).ok).toBe(true)
    expect(send('watcher', { type: 'room.enter', code, role: 'spectator' }).ok).toBe(true)
    const target = { code, lobbyVersion: view().lobbyVersion }
    expect(view('watcher')).toMatchObject({ self: { role: 'spectator' }, spectatorCount: 1 })
    expect(view('watcher').seats.map((seat) => seat.displayName)).toEqual(['Sam', 'Lee'])
    expect(JSON.stringify(view('watcher'))).not.toContain(hostCredential)
    expect(JSON.stringify(view('watcher'))).not.toContain(spectatorCredential)
    expect(send('watcher', { type: 'room.ready', ...target, ready: true })).toMatchObject({ ok: false, code: 'player-required' })

    const settings = { startingStack: 1500, smallBlind: 10, bigBlind: 20 }
    expect(send('player', { type: 'room.settings', ...target, settings })).toMatchObject({ ok: false, code: 'host-required' })
    const ready = { type: 'room.ready', ...target, ready: true } as const
    expect(send('player', { ...ready, settings })).toMatchObject({ ok: false, code: 'host-required' })
    expect(view().seats.every((seat) => !seat.ready)).toBe(true)
    expect(send('player', ready).ok).toBe(true)
    expect(send('host', { type: 'room.settings', ...target, settings: { ...settings, startingStack: 1200 } }).ok).toBe(true)
    expect(view('watcher')).toMatchObject({ stage: 'waiting', seats: [{ ready: false }, { ready: true }] })
    expect(send('host', ready)).toMatchObject({ ok: false, code: 'stale-lobby' })

    const confirm = { ...ready, lobbyVersion: view().lobbyVersion, settings }
    const readyId = randomUUID()
    expect(send('host', confirm, readyId).ok).toBe(true)
    const dealt = view('watcher')
    expect(dealt).toMatchObject({ stage: 'playing', settings, match: { totalChips: 3000 }, table: { handId: 1, committedChips: 30 } })
    expect(send('host', confirm, readyId).ok).toBe(true)
    expect(view('watcher')).toBe(dealt)
    expect(send('watcher', { type: 'room.enter', code, role: 'player' }).ok).toBe(true)
    expect(view('watcher')).toMatchObject({ self: { role: 'spectator' }, lateSeating: { status: 'reserved' } })
    expect(send('watcher', { type: 'room.cancel-late-seat', code }).ok).toBe(true)
    guest('late')
    expect(send('late', { type: 'room.enter', code, role: 'spectator' }).ok).toBe(true)
    expect(view('late')).toMatchObject({ stage: 'playing', spectatorCount: 2 })
  } finally {
    lobby.dispose()
  }
})

test('seat IDs stay stable and the longest-seated player becomes host after a departure', () => {
  const { lobby, send, guest, view, snapshots } = createLobby()
  try {
    guest('host')
    send('host', { type: 'room.create' })
    const { code } = view()
    for (let index = 1; index <= 8; index++) {
      const connection = `player-${index}`
      guest(connection)
      expect(send(connection, { type: 'room.enter', code, role: 'player' })).toMatchObject(index === 8
        ? { ok: false, code: 'room-full' }
        : { ok: true })
    }
    expect(send('player-8', { type: 'room.enter', code, role: 'spectator' }).ok).toBe(true)
    expect(send('player-1', { type: 'room.ready', code, lobbyVersion: view().lobbyVersion, ready: true }).ok).toBe(true)
    expect(send('host', { type: 'room.leave', code }).ok).toBe(true)
    expect(snapshots.get('host')).toBeNull()

    expect(send('player-8', { type: 'room.enter', code, role: 'player' }).ok).toBe(true)
    expect(view('player-8')).toMatchObject({ self: { role: 'player', seatId: 0 }, spectatorCount: 0 })
    expect(view('player-1').seats.filter((seat) => seat.host)).toEqual([
      { seatId: 1, displayName: 'player-1', kind: 'human', host: true, connected: true, ready: true, reconnectUntil: null, nextHandStack: null },
    ])
  } finally {
    lobby.dispose()
  }
})

test('a seat can reconnect during its grace period, and spectators alone do not keep a room open', () => {
  vi.useFakeTimers()
  const { lobby, send, guest, view, snapshots } = createLobby()
  try {
    const credential = guest('host', 'Sam')
    guest('player', 'Lee')
    guest('watcher', 'Alex')
    send('host', { type: 'room.create' })
    const { code } = view()
    send('player', { type: 'room.enter', code, role: 'player' })
    send('watcher', { type: 'room.enter', code, role: 'spectator' })
    const target = { code, lobbyVersion: view().lobbyVersion }
    send('host', { type: 'room.ready', ...target, ready: true })

    lobby.disconnect('host')
    send('player', { type: 'room.ready', ...target, ready: true })
    expect(view('watcher')).toMatchObject({ stage: 'waiting', seats: [{ host: true, ready: true, connected: false }, { ready: true }] })
    vi.advanceTimersByTime(59_000)
    expect(lobby.connect('restored', credential).guest).toEqual({ displayName: 'Sam' })
    expect(view('restored')).toMatchObject({ stage: 'playing', table: { handId: 1 }, self: { role: 'player', seatId: 0 } })
    expect(send('host', { type: 'room.ready', ...target, ready: true })).toMatchObject({ ok: false, code: 'guest-required' })

    lobby.disconnect('restored')
    vi.advanceTimersByTime(60_000)
    expect(view('player').seats).toEqual([
      { seatId: 1, displayName: 'Lee', kind: 'human', host: true, connected: true, ready: true, reconnectUntil: null, nextHandStack: null },
    ])
    expect(lobby.connect('too-late', credential).guest).toBeNull()
    lobby.disconnect('player')
    vi.advanceTimersByTime(15 * 60_000)
    expect(snapshots.get('watcher')).toBeNull()
    expect(send('watcher', { type: 'room.inspect', code })).toMatchObject({ ok: false, code: 'not-found' })
  } finally {
    lobby.dispose()
  }
})

test('the host manages bot seats without resetting human readiness', () => {
  const { lobby, send, guest, view } = createLobby()
  try {
    guest('host')
    guest('player')
    send('host', { type: 'room.create' })
    const { code } = view()
    const target = () => ({ code, lobbyVersion: view().lobbyVersion })
    expect(send('player', { type: 'room.enter', code, role: 'player' }).ok).toBe(true)
    expect(send('player', { type: 'room.ready', ...target(), ready: true }).ok).toBe(true)
    const firstBot = { type: 'room.add-bot', ...target() } as const
    const commandId = randomUUID()
    expect(send('host', firstBot, commandId).ok).toBe(true)
    expect(send('host', firstBot, commandId).ok).toBe(true)
    expect(view().seats).toMatchObject([{ ready: false }, { ready: true }, { kind: 'bot', ready: true }])
    expect(send('player', { type: 'room.add-bot', ...target() })).toMatchObject({ ok: false, code: 'host-required' })
    expect(send('host', { type: 'room.remove-bot', ...target(), seatId: 1 })).toMatchObject({ ok: false, code: 'bot-not-found' })
    const remove = { type: 'room.remove-bot', ...target(), seatId: 2 } as const
    expect(send('host', remove).ok).toBe(true)
    expect(send('host', remove)).toMatchObject({ ok: false, code: 'stale-lobby' })
    expect(view().seats).toMatchObject([{ ready: false }, { ready: true }])

    for (let count = 0; count < 6; count++) {
      expect(send('host', { type: 'room.add-bot', ...target() }).ok).toBe(true)
    }
    expect(send('host', { type: 'room.add-bot', ...target() })).toMatchObject({ ok: false, code: 'room-full' })
    expect(send('host', { type: 'room.leave', code }).ok).toBe(true)
    expect(view('player')).toMatchObject({ stage: 'playing', table: { handId: 1 } })
    expect(view('player').seats[0]).toMatchObject({ seatId: 1, host: true, ready: true })
  } finally {
    lobby.dispose()
  }
})

test('the host can resize a waiting room without changing human seats or readiness', () => {
  vi.useFakeTimers()
  const { lobby, guest, send, view } = createLobby()
  try {
    guest('host')
    guest('lee')
    const credential = guest('ana')
    guest('watcher')
    expect(send('host', { type: 'room.create', maxPlayers: 6 }).ok).toBe(true)
    const { code } = view()
    const target = () => ({ code, lobbyVersion: view().lobbyVersion })
    const resize = (maxPlayers: number) => send('host', { type: 'room.set-max-players', ...target(), maxPlayers })
    const enter = { type: 'room.enter', code, role: 'player' } as const
    for (let index = 0; index < 3; index++) {
      expect(send('host', { type: 'room.add-bot', ...target() }).ok).toBe(true)
    }
    expect(send('lee', enter).ok).toBe(true)
    expect(send('ana', enter).ok).toBe(true)
    expect(send('lee', { type: 'room.ready', ...target(), ready: true }).ok).toBe(true)
    lobby.disconnect('ana')
    expect(send('watcher', { ...enter, role: 'spectator' }).ok).toBe(true)

    const before = view()
    expect(send('lee', { type: 'room.set-max-players', ...target(), maxPlayers: 4 }))
      .toMatchObject({ ok: false, code: 'host-required' })
    expect(resize(2)).toMatchObject({ ok: false, code: 'too-many-human-players' })
    expect(view()).toBe(before)

    expect(resize(4).ok).toBe(true)
    expect(view('watcher')).toMatchObject({ maxPlayers: 4, seats: [
      { seatId: 0, host: true }, { seatId: 1, kind: 'bot' },
      { seatId: 4, ready: true }, { seatId: 5, kind: 'human', connected: false },
    ] })
    expect(send('watcher', enter)).toMatchObject({ ok: false, code: 'room-full' })
    expect(send('host', { type: 'room.add-bot', ...target() })).toMatchObject({ ok: false, code: 'room-full' })
    expect(send('host', { type: 'room.set-max-players', code, lobbyVersion: before.lobbyVersion, maxPlayers: 5 }))
      .toMatchObject({ ok: false, code: 'stale-lobby' })

    expect(resize(3).ok).toBe(true)
    expect(view().seats.map(({ seatId }) => seatId)).toEqual([0, 4, 5])
    expect(resize(4).ok).toBe(true)
    expect(send('watcher', enter).ok).toBe(true)
    expect(view('watcher').self).toEqual({ role: 'player', seatId: 1 })

    lobby.connect('restored', credential)
    for (const connection of ['host', 'restored', 'watcher']) {
      expect(send(connection, { type: 'room.ready', ...target(), ready: true }).ok).toBe(true)
    }
    expect(view()).toMatchObject({ stage: 'playing', maxPlayers: 4 })
    expect(resize(5)).toMatchObject({ ok: false, code: 'seating-closed' })
    guest('late')
    expect(send('late', enter)).toMatchObject({ ok: false, code: 'room-full' })
  } finally {
    lobby.dispose()
  }
})

test('a bot takes its turn and settles the final payouts when the last human busts', () => {
  vi.useFakeTimers()
  const openingCards: Card[] = [
    { rank: 14, suit: 'clubs' }, { rank: 14, suit: 'hearts' }, { rank: 4, suit: 'hearts' },
    { rank: 13, suit: 'diamonds' }, { rank: 13, suit: 'spades' }, { rank: 3, suit: 'diamonds' },
    { rank: 5, suit: 'clubs' }, { rank: 13, suit: 'hearts' }, { rank: 13, suit: 'clubs' }, { rank: 9, suit: 'hearts' },
    { rank: 6, suit: 'clubs' }, { rank: 9, suit: 'spades' }, { rank: 7, suit: 'clubs' }, { rank: 2, suit: 'clubs' },
  ]
  const { lobby, send, guest, view } = createLobby(() => [
    ...openingCards,
    ...createDeck().filter((card) => !openingCards.some(({ rank, suit }) => card.rank === rank && card.suit === suit)),
  ])
  try {
    guest('host')
    guest('watcher')
    guest('reserve')
    send('host', { type: 'room.create' })
    const { code } = view()
    const target = () => ({ code, lobbyVersion: view().lobbyVersion })
    const settings = { startingStack: 10, smallBlind: 5, bigBlind: 10 }
    expect(send('host', { type: 'room.settings', ...target(), settings }).ok).toBe(true)
    for (let count = 0; count < 2; count++) expect(send('host', { type: 'room.add-bot', ...target() }).ok).toBe(true)
    expect(send('host', { type: 'room.ready', ...target(), ready: true }).ok).toBe(true)
    expect(send('host', { type: 'room.remove-bot', ...target(), seatId: 1 })).toMatchObject({ ok: false, code: 'seating-closed' })

    const act = { type: 'table.act', code, handId: 1 } as const
    expect(send('host', { ...act, turnId: 1, action: { kind: 'all-in' } }).ok).toBe(true)
    expect(send('reserve', { type: 'room.takeover', code, seatId: 2 }).ok).toBe(true)
    vi.advanceTimersByTime(400)
    expect(send('watcher', { type: 'room.enter', code, role: 'spectator' }).ok).toBe(true)
    expect(view('watcher')).toMatchObject({ stage: 'playing', self: { role: 'spectator' }, table: { turn: { seatId: 1, turnId: 2 } } })
    expect(JSON.stringify(view('watcher'))).not.toContain('holeCards')
    expect(send('host', { ...act, turnId: 2, action: { kind: 'fold' } })).toMatchObject({ ok: false, code: 'illegal-action' })
    vi.advanceTimersByTime(250)

    const result = view('watcher')
    expect(result).toMatchObject({
      stage: 'finished', outcome: { kind: 'bots-remaining' },
      match: { totalChips: 30, retiredChips: 0, exits: [{ seatId: 0, reason: 'busted' }] },
      table: {
        lastAction: { seatId: 1, action: { kind: 'call' } },
        players: [{ stack: 0 }, { kind: 'bot', stack: 15 }, { kind: 'bot', stack: 15 }],
        pots: [{ chips: 30, awards: expect.arrayContaining([{ seatId: 1, chips: 15 }, { seatId: 2, chips: 15 }]) }],
      },
    })
    expect(view().self).toEqual({ role: 'spectator' })
    expect(view('reserve')).toMatchObject({ stage: 'finished', self: { role: 'spectator' }, takeovers: [] })
    expect(send('host', { type: 'table.deal-next', code, handId: 1 })).toMatchObject({ ok: false, code: 'player-required' })
    vi.advanceTimersByTime(10_000)
    expect(view('watcher')).toBe(result)
  } finally {
    lobby.dispose()
  }
})

test('carries stacks and blinds across hands, lets a short stack survive, and sends bust-outs to the rail', () => {
  const deck = createDeck()
  const ace = deck.find((card) => card.rank === 14 && card.suit === 'clubs')!
  let deals = 0
  const { lobby, guest, send, code, table, turn, act, checkDown, next } = createMatch(3, () => {
    deals++
    return deals === 4 ? [deck[0]!, ace, ...deck.slice(1).filter((card) => card !== ace)] : deck
  })
  try {
    act(0, { kind: 'raise', to: 97 })
    act(1, { kind: 'call' })
    act(2, { kind: 'fold' })
    checkDown()
    expect(table().table.players.map(({ stack }) => stack)).toEqual([207, 3, 90])
    expect(table()).toMatchObject({ stage: 'between-hands', canDealNext: true })

    expect(next('player-2').ok).toBe(true)
    expect(table().table.positions).toEqual({ buttonSeatId: 1, smallBlindSeatId: 2, bigBlindSeatId: 0 })
    act(1, { kind: 'all-in' })
    act(2, { kind: 'fold' })
    expect(table().table.players.map(({ stack }) => stack)).toEqual([206, 9, 85])
    expect(table('player-1').self).toMatchObject({ role: 'player', seatId: 1 })

    const dealId = randomUUID()
    const dealThird = { type: 'table.deal-next', code, handId: 2 } as const
    expect(send('player-2', dealThird, dealId).ok).toBe(true)
    expect(send('player-2', dealThird, dealId).ok).toBe(true)
    expect(send('player-0', dealThird)).toMatchObject({ ok: false, code: 'stale-hand' })
    expect(table().table.positions).toEqual({ buttonSeatId: 2, smallBlindSeatId: 0, bigBlindSeatId: 1 })
    const thirdTurn = turn()
    expect(thirdTurn.handId).toBe(3)
    guest('late')
    expect(send('late', { type: 'room.enter', code, role: 'player' }).ok).toBe(true)
    expect(table('late')).toMatchObject({ self: { role: 'spectator' }, lateSeating: { status: 'reserved' }, match: { totalChips: 300 } })
    act(2, { kind: 'call' })
    act(0, { kind: 'call' })
    checkDown()
    expect(table().table.players.map(({ stack }) => stack)).toEqual([196, 0, 104])
    expect(table('player-1')).toMatchObject({
      self: { role: 'spectator' },
      match: { retiredChips: 0, exits: [{ seatId: 1, reason: 'busted', retiredChips: 0 }] },
    })
    expect(table('player-1').self).toEqual({ role: 'spectator' })
    expect(table('late')).toMatchObject({
      stage: 'between-hands', self: { role: 'spectator' }, lateSeating: { status: 'closed' }, match: { totalChips: 300, lateEntries: [] },
    })
    expect(send('late', { type: 'room.enter', code, role: 'player' })).toMatchObject({ ok: false, code: 'seating-closed' })
    expect(next('player-1')).toMatchObject({ ok: false, code: 'player-required' })

    expect(next('player-2').ok).toBe(true)
    expect(table('player-1')).toMatchObject({
      stage: 'playing', self: { role: 'spectator' },
      table: { handId: 4, positions: { buttonSeatId: 0, smallBlindSeatId: 0, bigBlindSeatId: 2 } },
    })
    expect(table().table.players.map(({ seatId }) => seatId)).toEqual([0, 2])
    expect(send('player-2', {
      type: 'table.act', code, handId: thirdTurn.handId, turnId: thirdTurn.turnId, action: { kind: 'fold' },
    })).toMatchObject({ ok: false, code: 'stale-turn' })
    act(0, { kind: 'all-in' })
    act(2, { kind: 'call' })
    expect(table()).toMatchObject({ stage: 'finished', outcome: { kind: 'winner', seatId: 0 } })
    expect(table().table.players.map(({ stack }) => stack)).toEqual([300, 0])
    expect(next('player-0')).toMatchObject({ ok: false, code: 'match-finished' })
    expect(send('player-0', { type: 'room.leave', code }).ok).toBe(true)
    expect(table()).toMatchObject({ stage: 'finished', outcome: { kind: 'winner', seatId: 0 }, match: { retiredChips: 0 } })
    expect(deals).toBe(4)
  } finally {
    lobby.dispose()
  }
})

test('reconnect holds and late reservations count toward capacity, and the new stack enters after payout', () => {
  vi.useFakeTimers()
  const { lobby, guest, send, code, credentials, table, turn, act, next } = createMatch(7)
  try {
    guest('other-guest')
    lobby.disconnect('player-2')
    const join = { type: 'room.enter', code, role: 'player' } as const
    expect(send('watcher', join).ok).toBe(true)
    expect(send('watcher', join).ok).toBe(true)
    expect(table()).toMatchObject({ self: { role: 'spectator' }, lateSeating: { status: 'reserved' }, match: { totalChips: 700, lateEntries: [] } })
    expect(send('other-guest', { type: 'room.inspect', code })).toMatchObject({
      result: { entry: { playerCount: 8, lateSeating: { status: 'full' } } },
    })
    expect(send('other-guest', join)).toMatchObject({ ok: false, code: 'room-full' })
    expect(send('watcher', { type: 'room.cancel-late-seat', code }).ok).toBe(true)
    expect(send('other-guest', join).ok).toBe(true)
    lobby.disconnect('other-guest')
    expect(send('watcher', join).ok).toBe(true)

    for (const seatId of [3, 4, 5, 6, 0, 1]) act(seatId, { kind: 'fold' })
    expect(table()).toMatchObject({
      stage: 'between-hands', canDealNext: false, self: { role: 'player', seatId: 7, holeCards: null, legalActions: [] },
      match: { totalChips: 800, retiredChips: 0, lateEntries: [{ seatId: 7, displayName: 'watcher', chips: 100, afterHandId: 1 }] },
      table: { handId: 1, result: { kind: 'uncontested', winnerSeatId: 2 } },
    })
    expect(table().seats[7]).toMatchObject({ seatId: 7, nextHandStack: 100 })
    expect(next('watcher')).toMatchObject({ ok: false, code: 'reconnect-pending' })
    lobby.connect('restored', credentials[2])
    expect(next('watcher').ok).toBe(true)
    expect(turn().handId).toBe(2)
    expect(table()).toMatchObject({ self: { role: 'player', seatId: 7, holeCards: expect.any(Array) }, table: { positions: { bigBlindSeatId: 3 } } })
    expect(table().table.players[7]).toMatchObject({ stack: 100, committedThisHand: 0, exitReason: null })
  } finally {
    lobby.dispose()
  }
})

test('a vacated chair can be reused without changing the prior hand and fresh seating closes at deal four', () => {
  const { lobby, guest, send, code, table, turn, act, next } = createMatch(3)
  try {
    act(0, { kind: 'fold' })
    act(1, { kind: 'fold' })
    const join = { type: 'room.enter', code, role: 'player' } as const
    const leave = { type: 'room.leave', code } as const
    expect(send('player-1', leave).ok).toBe(true)
    expect(send('player-1', join)).toMatchObject({ ok: false, code: 'late-seat-ineligible' })
    guest('first-newcomer')
    expect(send('first-newcomer', join).ok).toBe(true)
    expect(table().seats[1]).toMatchObject({ seatId: 1, displayName: 'first-newcomer', nextHandStack: 100 })
    expect(send('first-newcomer', leave).ok).toBe(true)
    guest('second-newcomer')
    expect(send('second-newcomer', join).ok).toBe(true)
    expect(table()).toMatchObject({ stage: 'between-hands', match: { totalChips: 500, retiredChips: 195 }, table: { handId: 1 } })
    expect(table().table.players[1]).toMatchObject({ seatId: 1, displayName: 'player-1', stack: 0, exitReason: 'left' })
    expect(table('second-newcomer').self).toMatchObject({ role: 'player', seatId: 1, holeCards: null })

    for (const handId of [2, 3]) {
      expect(next('player-0').ok).toBe(true)
      expect(turn().handId).toBe(handId)
      expect(table().table.players[1]).toMatchObject({ displayName: 'second-newcomer', exitReason: null })
      while (table().stage === 'playing') {
        const { seatId } = turn()
        act(seatId, { kind: 'fold' }, table().table.players[seatId]!.displayName)
      }
    }
    guest('last-arrival')
    expect(send('last-arrival', join).ok).toBe(true)
    expect(table('last-arrival')).toMatchObject({ self: { role: 'player', seatId: 3, holeCards: null }, match: { totalChips: 600 } })
    expect(next('last-arrival').ok).toBe(true)
    expect(turn().handId).toBe(4)
    expect(table().lateSeating).toMatchObject({ status: 'closed' })
    expect(send('watcher', join)).toMatchObject({ ok: false, code: 'seating-closed' })
  } finally {
    lobby.dispose()
  }
})

test('restores an acting seat during grace, then checks and folds automatically on later expiry', () => {
  vi.useFakeTimers()
  const { lobby, code, send, credentials, table, turn, act } = createMatch(2)
  try {
    const prior = table('player-0').self
    const initial = turn()
    vi.advanceTimersByTime(120_000)
    expect(turn()).toEqual(initial)
    const reconnectUntil = Date.now() + 60_000
    lobby.disconnect('player-0')
    expect(table().table.players[0]).toMatchObject({ connected: false, reconnectUntil })
    vi.advanceTimersByTime(59_000)
    expect(turn()).toEqual(initial)
    expect(lobby.connect('restored', credentials[0]).guest).toEqual({ displayName: 'player-0' })
    expect(table('restored').self).toEqual(prior)
    expect(table().table.players[0]).toMatchObject({ connected: true, reconnectUntil: null })
    expect(send('player-0', {
      type: 'table.act', code, handId: initial.handId, turnId: initial.turnId, action: { kind: 'fold' },
    })).toMatchObject({ ok: false, code: 'guest-required' })
    act(0, { kind: 'call' }, 'restored')

    lobby.disconnect('player-1')
    vi.advanceTimersByTime(60_000)
    expect(lobby.connect('late', credentials[1]).guest).toBeNull()
    expect(table()).toMatchObject({
      stage: 'playing', match: { retiredChips: 0 },
      table: {
        street: 'flop',
        turn: { seatId: 0, turnId: 4 },
        lastAction: { seatId: 1, action: { kind: 'check' }, automatic: 'timeout' },
        players: [{ withdrawal: null }, { withdrawal: 'timeout' }],
      },
    })
    act(0, { kind: 'bet', to: 10 }, 'restored')
    expect(table()).toMatchObject({
      stage: 'finished', outcome: { kind: 'winner', seatId: 0 },
      match: { retiredChips: 90, exits: [{ seatId: 1, reason: 'timeout', retiredChips: 90 }] },
      table: {
        lastAction: { seatId: 1, action: { kind: 'fold' }, automatic: 'timeout' },
        pots: [{ chips: 20, awards: [{ seatId: 0, chips: 20 }] }],
        refund: { seatId: 0, chips: 10 },
      },
    })
  } finally {
    lobby.dispose()
  }
})

test('replacement requires unanimous approval and a reconnect or rejection cancels the vote', () => {
  vi.useFakeTimers()
  const { lobby, code, credentials, send, table, turn, act } = createMatch(3)
  try {
    act(0, { kind: 'call' })
    const currentTurn = turn()
    const propose = () => {
      expect(send('player-0', {
        type: 'room.propose-replacement', code, seatId: 1, reconnectUntil: table().seats[1]!.reconnectUntil!,
      })).toMatchObject({ ok: true })
      expect(table().replacement).toMatchObject({ targetSeatId: 1, approvalCount: 1, requiredApprovals: 2, voter: 'ineligible' })
      expect(table('player-2').replacement?.voter).toBe('eligible')
      return { type: 'room.vote-replacement', code, proposalId: table().replacement!.proposalId } as const
    }

    lobby.disconnect('player-1')
    const first = propose()
    expect(send('watcher', { ...first, vote: 'approve' })).toMatchObject({ ok: false, code: 'player-required' })
    expect(turn()).toEqual(currentTurn)
    lobby.connect('returns', credentials[1])
    expect(table().replacement).toBeNull()
    expect(send('player-2', { ...first, vote: 'approve' })).toMatchObject({ ok: false, code: 'replacement-stale' })

    lobby.disconnect('returns')
    const second = propose()
    expect(send('player-2', { ...second, vote: 'reject' }).ok).toBe(true)
    expect(table().replacement).toBeNull()
    expect(table().seats[1]).toMatchObject({ kind: 'human', connected: false })

    const third = propose()
    expect(send('player-2', { ...third, vote: 'approve' }).ok).toBe(true)
    expect(table()).toMatchObject({
      replacement: null, match: { exits: [], retiredChips: 0 },
      table: { players: [{}, { kind: 'bot', stack: 95, committedThisHand: 5, reconnectUntil: null }, {}] },
    })
    expect(turn()).toEqual(currentTurn)
    lobby.connect('replaced', credentials[1])
    expect(table('replaced').self).toEqual({ role: 'spectator' })
    expect(send('replaced', {
      type: 'table.act', code, handId: currentTurn.handId, turnId: currentTurn.turnId, action: { kind: 'fold' },
    })).toMatchObject({ ok: false, code: 'player-required' })
    vi.advanceTimersByTime(650)
    expect(table()).toMatchObject({ table: { turn: { seatId: 2 }, lastAction: { seatId: 1, displayName: 'Bot 1' } } })
  } finally {
    lobby.dispose()
  }
})

test('one connected player can replace between hands and the next guest receives no previous hole cards', () => {
  vi.useFakeTimers()
  const { lobby, code, guest, send, table, act } = createMatch(2)
  try {
    act(0, { kind: 'fold' })
    expect(table('player-1').self).toMatchObject({ role: 'player', holeCards: expect.arrayContaining([expect.any(Object)]) })
    lobby.disconnect('player-1')
    expect(table()).toMatchObject({ stage: 'between-hands', canDealNext: false })
    expect(send('player-0', {
      type: 'room.propose-replacement', code, seatId: 1, reconnectUntil: table().seats[1]!.reconnectUntil!,
    })).toMatchObject({ ok: true })
    expect(table()).toMatchObject({ stage: 'between-hands', canDealNext: true, replacement: null })

    guest('new-player')
    expect(send('new-player', { type: 'room.takeover', code, seatId: 1 }).ok).toBe(true)
    expect(table('new-player')).toMatchObject({
      self: { role: 'player', seatId: 1, holeCards: null, legalActions: [] },
      table: { players: [{ stack: 95 }, { displayName: 'player-1', stack: 105 }] },
    })
    expect(send('new-player', { type: 'table.deal-next', code, handId: 1 }).ok).toBe(true)
    expect(table('new-player')).toMatchObject({
      stage: 'playing', self: { role: 'player', seatId: 1, holeCards: expect.arrayContaining([expect.any(Object)]) },
      table: { handId: 2, players: [{ stack: 85 }, { displayName: 'new-player', stack: 100 }] },
    })
  } finally {
    lobby.dispose()
  }
})

test('a live takeover is exclusive, can be canceled, and commits at settlement with the bot’s chips', () => {
  const { lobby, guest, send, view } = createLobby()
  try {
    for (const name of ['host', 'player', 'watcher', 'rival']) guest(name)
    send('host', { type: 'room.create' })
    const { code } = view()
    const target = () => ({ code, lobbyVersion: view().lobbyVersion })
    send('player', { type: 'room.enter', code, role: 'player' })
    send('host', { type: 'room.add-bot', ...target() })
    expect(send('watcher', { type: 'room.inspect', code })).toMatchObject({
      result: { entry: { takeoverSeats: [{ seatId: 2, displayName: 'Bot 1' }] } },
    })
    for (const name of ['host', 'player']) send(name, { type: 'room.ready', ...target(), ready: true })
    const reserve = { type: 'room.takeover', code, seatId: 2 } as const
    expect(send('watcher', reserve).ok).toBe(true)
    expect(view('watcher')).toMatchObject({ stage: 'playing', self: { role: 'spectator' }, takeovers: [{ seatId: 2, isMine: true }] })
    expect(view().takeovers).toEqual([{ seatId: 2, isMine: false }])
    expect(send('rival', { type: 'room.inspect', code })).toMatchObject({
      result: { entry: {
        stage: 'playing', takeoverSeats: [],
        seats: [
          { seatId: 0, displayName: 'host', kind: 'human' },
          { seatId: 1, displayName: 'player', kind: 'human' },
          { seatId: 2, displayName: 'Bot 1', kind: 'bot' },
        ],
      } },
    })
    expect(send('rival', reserve)).toMatchObject({ ok: false, code: 'takeover-pending' })
    expect(send('watcher', { type: 'room.enter', code, role: 'player' })).toMatchObject({ ok: false, code: 'seat-reserved' })
    expect(send('watcher', { type: 'room.cancel-takeover', code }).ok).toBe(true)
    expect(send('rival', reserve).ok).toBe(true)
    lobby.disconnect('rival')
    expect(send('watcher', reserve).ok).toBe(true)

    const fold = { type: 'table.act', code, handId: 1, action: { kind: 'fold' } } as const
    expect(send('host', { ...fold, turnId: 1 }).ok).toBe(true)
    expect(send('player', { ...fold, turnId: 2 }).ok).toBe(true)
    expect(view('watcher')).toMatchObject({
      stage: 'between-hands', self: { role: 'player', seatId: 2, holeCards: null, legalActions: [] }, takeovers: [],
      table: { players: [{ stack: 1_000 }, { stack: 995 }, { displayName: 'Bot 1', stack: 1_005 }] },
    })
    expect(send('watcher', { type: 'room.leave', code, expectedRole: 'spectator' })).toMatchObject({ ok: false, code: 'seat-changed' })
    expect(send('watcher', { type: 'table.deal-next', code, handId: 1 }).ok).toBe(true)
    expect(view('watcher')).toMatchObject({ stage: 'playing', self: { role: 'player', seatId: 2, holeCards: expect.any(Array) } })
  } finally {
    lobby.dispose()
  }
})

test('holds the next deal until a disconnected player’s original reservation expires', () => {
  vi.useFakeTimers()
  const { lobby, table, act, next } = createMatch(3)
  try {
    act(0, { kind: 'fold' })
    lobby.disconnect('player-0')
    vi.advanceTimersByTime(55_000)
    act(1, { kind: 'fold' })
    expect(table()).toMatchObject({ stage: 'between-hands', canDealNext: false, match: { retiredChips: 0 } })
    expect(next('player-2')).toMatchObject({ ok: false, code: 'reconnect-pending' })
    vi.advanceTimersByTime(5_000)
    expect(table()).toMatchObject({
      stage: 'between-hands', canDealNext: true,
      match: { retiredChips: 100, exits: [{ seatId: 0, reason: 'timeout', retiredChips: 100 }] },
    })
    expect(next('player-2').ok).toBe(true)
    expect(table().table.players.map(({ seatId }) => seatId)).toEqual([1, 2])
  } finally {
    lobby.dispose()
  }
})

test('keeps an all-in departure eligible for its payout and retires the winnings at the hand boundary', () => {
  const { lobby, code, snapshots, send, table, act } = createMatch(3)
  try {
    act(0, { kind: 'all-in' })
    expect(send('player-0', { type: 'room.leave', code }).ok).toBe(true)
    expect(snapshots.get('player-0')).toBeNull()
    expect(table().table.players[0]).toMatchObject({ withdrawal: 'left', folded: false, committedThisHand: 100 })
    expect(send('player-0', { type: 'room.enter', code, role: 'spectator' }).ok).toBe(true)
    expect(table('player-0').self).toEqual({ role: 'spectator' })
    act(1, { kind: 'call' })
    act(2, { kind: 'fold' })
    expect(table()).toMatchObject({
      stage: 'finished', outcome: { kind: 'winner', seatId: 2 },
      match: {
        retiredChips: 210,
        exits: [
          { seatId: 0, reason: 'left', retiredChips: 210 },
          { seatId: 1, reason: 'busted', retiredChips: 0 },
        ],
      },
      table: {
        result: { kind: 'showdown' },
        pots: [{ chips: 210, awards: [{ seatId: 0, chips: 210 }] }],
      },
    })
    expect(table('player-0').self).toEqual({ role: 'spectator' })
    expect(table('player-1').self).toEqual({ role: 'spectator' })
  } finally {
    lobby.dispose()
  }
})

test.each([
  { timing: 'reserved before payout', reserveBeforePayout: true },
  { timing: 'requested after payout', reserveBeforePayout: false },
])('blocks a bot takeover $timing for a guest who leaves all-in and busts', ({ reserveBeforePayout }) => {
  vi.useFakeTimers()
  const { lobby, guest, send, view } = createLobby()
  try {
    for (const name of ['host', 'departing', 'player', 'watcher']) guest(name)
    expect(send('host', { type: 'room.create' }).ok).toBe(true)
    const { code } = view()
    const target = () => ({ code, lobbyVersion: view().lobbyVersion })
    const watch = { type: 'room.enter', code, role: 'spectator' } as const
    const takeover = { type: 'room.takeover', code, seatId: 2 } as const
    expect(send('departing', { type: 'room.enter', code, role: 'player' }).ok).toBe(true)
    expect(send('host', { type: 'room.add-bot', ...target() }).ok).toBe(true)
    expect(send('player', { type: 'room.enter', code, role: 'player' }).ok).toBe(true)
    for (const name of ['host', 'departing', 'player']) {
      expect(send(name, { type: 'room.ready', ...target(), ready: true }).ok).toBe(true)
    }

    const act = { type: 'table.act', code, handId: 1 } as const
    expect(send('player', { ...act, turnId: 1, action: { kind: 'fold' } }).ok).toBe(true)
    expect(send('host', { ...act, turnId: 2, action: { kind: 'all-in' } }).ok).toBe(true)
    expect(send('departing', { ...act, turnId: 3, action: { kind: 'all-in' } }).ok).toBe(true)
    expect(send('departing', { type: 'room.leave', code }).ok).toBe(true)
    expect(send('departing', watch).ok).toBe(true)
    if (reserveBeforePayout) {
      expect(send('departing', takeover).ok).toBe(true)
      expect(view('departing')).toMatchObject({ stage: 'playing', takeovers: [{ seatId: 2, isMine: true }] })
    }

    vi.advanceTimersByTime(650) // The bot folds, leaving the host and the departing player at showdown.
    expect(view()).toMatchObject({
      stage: 'between-hands',
      match: { exits: [{ seatId: 1, reason: 'left', retiredChips: 0 }] },
      table: { pots: [{ awards: [{ seatId: 0 }] }] },
    })
    if (reserveBeforePayout) {
      expect(view('departing').self).toEqual({ role: 'spectator' })
    }
    expect(send('departing', takeover)).toMatchObject({ ok: false, code: 'takeover-unavailable' })
    expect(view('departing')).toMatchObject({ self: { role: 'spectator' }, canTakeOver: false, takeovers: [] })
    expect(send('departing', { type: 'room.inspect', code })).toMatchObject({ result: { entry: { takeoverSeats: [] } } })
    expect(send('watcher', takeover).ok).toBe(true)
    expect(view('watcher').self).toMatchObject({ role: 'player', seatId: 2 })
  } finally {
    lobby.dispose()
  }
})

test('withdraws immediately between hands and closes a match whose seats expire together', () => {
  vi.useFakeTimers()
  const { lobby, code, send, snapshots, table, act, next } = createMatch(3)
  try {
    act(0, { kind: 'fold' })
    act(1, { kind: 'fold' })
    expect(send('player-0', { type: 'room.leave', code }).ok).toBe(true)
    expect(table()).toMatchObject({
      stage: 'between-hands', canDealNext: true,
      match: { retiredChips: 100, exits: [{ seatId: 0, reason: 'left', retiredChips: 100 }] },
    })
    expect(next('player-1').ok).toBe(true)
    lobby.disconnect('player-1')
    lobby.disconnect('player-2')
    vi.advanceTimersByTime(60_000)
    expect(table()).toMatchObject({ stage: 'finished', outcome: { kind: 'closed' }, match: { retiredChips: 300 } })
    vi.advanceTimersByTime(14 * 60_000 - 1)
    expect(table().stage).toBe('finished')
    vi.advanceTimersByTime(1)
    expect(snapshots.get('watcher')).toBeNull()
    expect(send('watcher', { type: 'room.inspect', code })).toMatchObject({ ok: false, code: 'not-found' })
  } finally {
    lobby.dispose()
  }
})
