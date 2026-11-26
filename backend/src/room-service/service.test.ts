import { randomUUID } from 'node:crypto'

import { LobbyCommandSchema, RoomSnapshotSchema, type LobbyCommandInput, type RoomSnapshot } from '@cg-poker/shared'
import { afterEach, expect, test, vi } from 'vitest'

import { LobbyService } from './service.js'

function createLobby() {
  const snapshots = new Map<string, RoomSnapshot | null>()
  const lobby = new LobbyService((connection, snapshot) => {
    snapshots.set(connection, RoomSnapshotSchema.nullable().parse(snapshot))
  })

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

afterEach(() => vi.useRealTimers())

test('only the ready host can lock seats, and a settings change invalidates earlier confirmations', () => {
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
    expect(view('watcher').stage).toBe('locked')
    expect(send('watcher', { type: 'room.enter', code, role: 'player' })).toMatchObject({ ok: false, code: 'seating-closed' })
    guest('late')
    expect(send('late', { type: 'room.enter', code, role: 'spectator' }).ok).toBe(true)
    expect(view('late')).toMatchObject({ stage: 'locked', spectatorCount: 2 })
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
      { seatId: 1, displayName: 'player-1', host: true, connected: true, ready: false },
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
      { seatId: 1, displayName: 'Lee', host: true, connected: true, ready: false },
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
