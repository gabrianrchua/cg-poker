import { randomUUID } from 'node:crypto'

import {
  LobbyCommandSchema, RoomSnapshotSchema, type BettingAction, type LobbyCommandInput, type RoomSnapshot,
} from '@cg-poker/shared'
import { afterEach, expect, test, vi } from 'vitest'

import { createDeck, type Card } from '../game-engine/index.js'
import { LobbyService } from './service.js'

function createLobby(dealDeck = createDeck) {
  const snapshots = new Map<string, RoomSnapshot | null>()
  const lobby = new LobbyService((connection, snapshot) => {
    snapshots.set(connection, RoomSnapshotSchema.nullable().parse(snapshot))
  }, dealDeck, () => 0)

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
  expect(send(seats[0]!, { type: 'room.start', ...changed }).ok).toBe(true)

  function table(connection = 'watcher') {
    const room = view(connection)
    if (room.stage === 'waiting') throw new Error('Expected a match.')
    const stacks = room.table.players.reduce((total, player) => total + player.stack, 0)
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

test('only the ready host can deal, and a settings change invalidates earlier confirmations', () => {
  const { lobby, send, guest, view } = createLobby()
  try {
    const hostCredential = guest('host', 'Sam')
    guest('player', 'Lee')
    const spectatorCredential = guest('watcher', 'Alex')
    expect(send('host', { type: 'room.create' }).ok).toBe(true)
    const { code } = view()
    const initialTarget = { code, lobbyVersion: view().lobbyVersion }
    expect(send('host', { type: 'room.start', ...initialTarget })).toMatchObject({ ok: false, code: 'not-ready' })
    expect(send('watcher', { type: 'room.inspect', code: code.toLowerCase() })).toEqual({
      ok: true, result: { kind: 'room-entry', entry: { code, stage: 'waiting', playerCount: 1 } },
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
    const readyId = randomUUID()
    expect(send('host', ready, readyId).ok).toBe(true)
    expect(send('player', ready).ok).toBe(true)
    expect(view().self).toMatchObject({ canStart: true })
    expect(view('player').self).toMatchObject({ canStart: false })
    expect(send('player', { type: 'room.start', ...target })).toMatchObject({ ok: false, code: 'host-required' })

    expect(send('host', { type: 'room.settings', ...target, settings }).ok).toBe(true)
    expect(send('host', ready, readyId).ok).toBe(true)
    expect(send('host', ready)).toMatchObject({ ok: false, code: 'stale-lobby' })
    expect(view('watcher').settings).toEqual(settings)
    expect(view().seats.every((seat) => !seat.ready)).toBe(true)
    expect(view().self).toMatchObject({ canStart: false })

    const latestTarget = { code, lobbyVersion: view().lobbyVersion }
    for (const connection of ['host', 'player']) {
      expect(send(connection, { type: 'room.ready', ...latestTarget, ready: true }).ok).toBe(true)
    }
    expect(send('host', { type: 'room.start', ...latestTarget }).ok).toBe(true)
    expect(view('watcher').stage).toBe('playing')
    expect(send('watcher', { type: 'room.enter', code, role: 'player' })).toMatchObject({ ok: false, code: 'seating-closed' })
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
      { seatId: 1, displayName: 'player-1', kind: 'human', host: true, connected: true, ready: false },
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
    send('player', { type: 'room.ready', ...target, ready: true })

    lobby.disconnect('host')
    expect(view('watcher').seats[0]).toMatchObject({ host: true, connected: false })
    vi.advanceTimersByTime(59_000)
    expect(lobby.connect('restored', credential).guest).toEqual({ displayName: 'Sam' })
    expect(view('restored').self).toEqual({ role: 'player', seatId: 0, canStart: true })
    expect(send('host', { type: 'room.start', ...target })).toMatchObject({ ok: false, code: 'guest-required' })

    lobby.disconnect('restored')
    vi.advanceTimersByTime(60_000)
    expect(view('player').seats).toEqual([
      { seatId: 1, displayName: 'Lee', kind: 'human', host: true, connected: true, ready: false },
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

test('the human host manages bot seats and roster changes invalidate human readiness', () => {
  const { lobby, send, guest, view } = createLobby()
  try {
    guest('host')
    guest('player')
    send('host', { type: 'room.create' })
    const { code } = view()
    const target = (connection = 'host') => ({ code, lobbyVersion: view(connection).lobbyVersion })
    const firstBot = { type: 'room.add-bot', ...target() } as const
    const commandId = randomUUID()
    expect(send('host', firstBot, commandId).ok).toBe(true)
    expect(send('host', firstBot, commandId).ok).toBe(true)
    expect(view().seats).toHaveLength(2)
    expect(send('player', { type: 'room.enter', code, role: 'player' }).ok).toBe(true)
    expect(send('player', { type: 'room.add-bot', ...target() })).toMatchObject({ ok: false, code: 'host-required' })
    expect(send('host', { type: 'room.remove-bot', ...target(), seatId: 2 })).toMatchObject({ ok: false, code: 'bot-not-found' })
    expect(send('player', { type: 'room.ready', ...target(), ready: true }).ok).toBe(true)
    expect(send('host', { type: 'room.leave', code }).ok).toBe(true)
    expect(view('player').seats).toMatchObject([
      { seatId: 1, kind: 'bot', host: false, ready: true },
      { seatId: 2, kind: 'human', host: true, ready: false },
    ])

    const remove = { type: 'room.remove-bot', ...target('player'), seatId: 1 } as const
    expect(send('player', { type: 'room.ready', ...target('player'), ready: true }).ok).toBe(true)
    expect(send('player', remove).ok).toBe(true)
    expect(send('player', remove)).toMatchObject({ ok: false, code: 'stale-lobby' })
    expect(view('player').seats).toMatchObject([{ kind: 'human', ready: false }])

    for (let count = 0; count < 7; count++) {
      expect(send('player', { type: 'room.add-bot', ...target('player') }).ok).toBe(true)
    }
    expect(send('player', { type: 'room.add-bot', ...target('player') })).toMatchObject({ ok: false, code: 'room-full' })
    expect(send('host', { type: 'room.enter', code, role: 'player' })).toMatchObject({ ok: false, code: 'room-full' })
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
    send('host', { type: 'room.create' })
    const { code } = view()
    const target = () => ({ code, lobbyVersion: view().lobbyVersion })
    const settings = { startingStack: 10, smallBlind: 5, bigBlind: 10 }
    expect(send('host', { type: 'room.settings', ...target(), settings }).ok).toBe(true)
    for (let count = 0; count < 2; count++) expect(send('host', { type: 'room.add-bot', ...target() }).ok).toBe(true)
    expect(send('host', { type: 'room.ready', ...target(), ready: true }).ok).toBe(true)
    expect(send('host', { type: 'room.start', ...target() }).ok).toBe(true)
    expect(send('host', { type: 'room.remove-bot', ...target(), seatId: 1 })).toMatchObject({ ok: false, code: 'seating-closed' })

    const act = { type: 'table.act', code, handId: 1 } as const
    expect(send('host', { ...act, turnId: 1, action: { kind: 'all-in' } }).ok).toBe(true)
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
  const { lobby, send, code, table, turn, act, checkDown, next } = createMatch(3, () => {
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
    act(2, { kind: 'call' })
    act(0, { kind: 'call' })
    checkDown()
    expect(table().table.players.map(({ stack }) => stack)).toEqual([196, 0, 104])
    expect(table('player-1')).toMatchObject({
      self: { role: 'spectator' },
      match: { retiredChips: 0, exits: [{ seatId: 1, reason: 'busted', retiredChips: 0 }] },
    })
    expect(table('player-1').self).toEqual({ role: 'spectator' })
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
