import { randomBytes, randomInt } from 'node:crypto'

import {
  DEFAULT_MATCH_SETTINGS,
  MAX_PLAYERS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  type CommandErrorCode,
  type GuestIdentity,
  type LobbyAcknowledgement,
  type LobbyCommand,
  type RoomSnapshot,
} from '@cg-poker/shared'

import { applyBettingAction, settleHand, shuffleDeck, startHand, type Card } from '../game-engine/index.js'
import { canStart, findSeat, roomStage, type Guest, type Room } from './model.js'
import { projectRoom, projectRoomEntry } from './views.js'

const SEAT_RECONNECT_MS = 60_000
const IDLE_ROOM_MS = 15 * 60_000
const COMMAND_HISTORY_LIMIT = 128

const updated = { ok: true, result: { kind: 'updated' } } as const satisfies LobbyAcknowledgement

function rejected(code: CommandErrorCode, message: string): LobbyAcknowledgement {
  return { ok: false, code, message }
}

function sessionAcknowledgement(guest: Guest): LobbyAcknowledgement {
  return {
    ok: true,
    result: { kind: 'session', guest: { displayName: guest.displayName }, reconnectCredential: guest.reconnectCredential },
  }
}

export class LobbyService {
  readonly #rooms = new Map<string, Room>()
  readonly #credentials = new Map<string, Guest>()
  readonly #connections = new Map<string, Guest>()
  readonly #sendSnapshot: (connectionId: string, snapshot: RoomSnapshot | null) => void
  readonly #dealDeck: () => readonly Card[]

  constructor(sendSnapshot: (connectionId: string, snapshot: RoomSnapshot | null) => void,
    dealDeck = () => shuffleDeck(randomInt),
  ) {
    this.#sendSnapshot = sendSnapshot
    this.#dealDeck = dealDeck
  }

  connect(connectionId: string, credential?: string): { guest: GuestIdentity | null; previousConnectionId?: string } {
    const guest = credential ? this.#credentials.get(credential) : undefined
    if (!guest) return { guest: null }

    const previousConnectionId = guest.connectionId
    if (previousConnectionId) this.#connections.delete(previousConnectionId)
    clearTimeout(guest.expiry)
    guest.expiry = undefined
    guest.connectionId = connectionId
    this.#connections.set(connectionId, guest)

    if (guest.room) this.#publish(guest.room)
    else this.#sendSnapshot(connectionId, null)

    return { guest: { displayName: guest.displayName }, previousConnectionId }
  }

  disconnect(connectionId: string): void {
    const guest = this.#connections.get(connectionId)
    if (!guest) return

    this.#connections.delete(connectionId)
    guest.connectionId = undefined
    const room = guest.room
    const seat = room && findSeat(room, guest)
    // An active hand retains its seats until match withdrawals can resolve their turns.
    if (!room || !seat || roomStage(room) !== 'playing') {
      this.#scheduleGuestExpiry(guest, seat ? SEAT_RECONNECT_MS : IDLE_ROOM_MS)
    }

    if (room) this.#publish(room)
  }

  command(connectionId: string, command: LobbyCommand): LobbyAcknowledgement {
    let guest = this.#connections.get(connectionId)
    if (!guest) {
      if (command.type !== 'session.bootstrap') return rejected('guest-required', 'Enter a display name first.')

      guest = {
        reconnectCredential: randomBytes(32).toString('base64url'),
        displayName: command.displayName,
        connectionId,
        commandHistory: new Map(),
        room: undefined,
        expiry: undefined,
      }
      this.#credentials.set(guest.reconnectCredential, guest)
      this.#connections.set(connectionId, guest)
    }

    // Commands and timeout callbacks are synchronous. Validation and mutation run together.
    const fingerprint = JSON.stringify(command)
    const previous = guest.commandHistory.get(command.commandId)
    if (previous) return previous.fingerprint === fingerprint
      ? previous.response
      : rejected('invalid-command', 'This command was already used.')

    const response = this.#apply(guest, command)
    guest.commandHistory.set(command.commandId, { fingerprint, response })
    if (guest.commandHistory.size > COMMAND_HISTORY_LIMIT) {
      const oldest = guest.commandHistory.keys().next()
      if (!oldest.done) guest.commandHistory.delete(oldest.value)
    }
    return response
  }

  dispose(): void {
    for (const room of this.#rooms.values()) clearTimeout(room.expiry)
    for (const guest of this.#credentials.values()) clearTimeout(guest.expiry)
    this.#rooms.clear()
    this.#credentials.clear()
    this.#connections.clear()
  }

  #apply(guest: Guest, command: LobbyCommand): LobbyAcknowledgement {
    switch (command.type) {
      case 'session.bootstrap':
        return sessionAcknowledgement(guest)
      case 'room.create':
        return this.#createRoom(guest)
      case 'room.inspect': {
        const room = this.#rooms.get(command.code)
        return room
          ? { ok: true, result: { kind: 'room-entry', entry: projectRoomEntry(room) } }
          : rejected('not-found', 'This room is unavailable. Check the invite or ask the host for a new one.')
      }
      case 'room.enter':
        return this.#enterRoom(guest, command.code, command.role)
    }

    const room = guest.room
    if (!room || room.code !== command.code) return rejected('not-in-room', 'You are not in this room.')

    const seat = findSeat(room, guest)
    if (command.type === 'room.leave') {
      if (seat && roomStage(room) === 'playing') return rejected('hand-in-progress', 'Your seat stays at the table until this hand ends.')
      this.#leaveRoom(guest)
      return updated
    }

    if (command.type === 'table.act') {
      if (!seat) return rejected('player-required', 'Only seated players can bet.')
      return this.#act(room, seat.seatId, command)
    }

    if (room.hand) return rejected('seating-closed', 'The first hand has already been dealt.')
    if (!seat) return rejected('player-required', 'Take a seat to use player controls.')
    if (command.lobbyVersion !== room.lobbyVersion) {
      return rejected('stale-lobby', 'The seats or settings changed. Review the lobby and try again.')
    }
    if (command.type === 'room.ready') {
      if (seat.ready !== command.ready) {
        seat.ready = command.ready
        this.#publish(room)
      }
      return updated
    }

    if (room.seats[0] !== seat) return rejected('host-required', 'Only the host can do that.')
    if (command.type === 'room.settings') {
      const { startingStack, smallBlind, bigBlind } = command.settings
      if (room.settings.startingStack !== startingStack
        || room.settings.smallBlind !== smallBlind || room.settings.bigBlind !== bigBlind) {
        room.settings = command.settings
        this.#resetReady(room)
        this.#publish(room)
      }
      return updated
    }

    if (!canStart(room, guest)) return rejected('not-ready', 'At least two players must be connected and ready.')
    const state = startHand({
      seats: room.seats.map(({ seatId }) => ({ seatId, stack: room.settings.startingStack })),
      button: { kind: 'first-hand', buttonSeatId: room.seats[randomInt(room.seats.length)]!.seatId },
      deck: this.#dealDeck(),
      settings: room.settings,
    })
    room.hand = {
      handId: 1,
      turnId: 1,
      state,
      names: new Map(room.seats.map(({ seatId, guest }) => [seatId, guest.displayName])),
      lastAction: null,
      settlement: state.phase.kind === 'betting' ? null : settleHand(state),
    }
    this.#publish(room)
    return updated
  }

  #act(room: Room, seatId: number, command: Extract<LobbyCommand, { type: 'table.act' }>): LobbyAcknowledgement {
    const hand = room.hand
    if (!hand || hand.settlement || command.handId !== hand.handId || command.turnId !== hand.turnId) {
      return rejected('stale-turn', 'This turn has ended. Check the current table before trying again.')
    }

    const result = applyBettingAction(hand.state, seatId, command.action)
    if (!result.accepted) return rejected('illegal-action', result.reason === 'out-of-turn'
      ? 'It is another player’s turn.'
      : 'That action is unavailable. Check the current betting options.')

    const before = hand.state.players.find((player) => player.seatId === seatId)!
    const after = result.state.players.find((player) => player.seatId === seatId)!
    const settlement = result.state.phase.kind === 'betting' ? null : settleHand(result.state)
    room.hand = {
      ...hand,
      state: result.state,
      turnId: hand.turnId + 1,
      lastAction: { seatId, action: command.action, chipsPaid: before.stack - after.stack, street: hand.state.street },
      settlement,
    }
    if (settlement) {
      for (const { guest } of room.seats) {
        if (!guest.connectionId) this.#scheduleGuestExpiry(guest, SEAT_RECONNECT_MS)
      }
    }
    this.#publish(room)
    return updated
  }

  #createRoom(guest: Guest): LobbyAcknowledgement {
    if (guest.room) return rejected('already-in-room', 'Leave your current room first.')

    let code: string
    do {
      code = Array.from({ length: ROOM_CODE_LENGTH }, () => ROOM_CODE_ALPHABET.charAt(randomInt(ROOM_CODE_ALPHABET.length))).join('')
    } while (this.#rooms.has(code))

    const room: Room = {
      code,
      seats: [{ seatId: 0, guest, ready: false }],
      spectators: new Set(),
      hand: undefined,
      settings: { ...DEFAULT_MATCH_SETTINGS },
      revision: 0,
      lobbyVersion: 0,
      expiry: undefined,
    }
    this.#rooms.set(code, room)
    guest.room = room
    this.#publish(room)
    return updated
  }

  #enterRoom(guest: Guest, code: string, role: 'player' | 'spectator'): LobbyAcknowledgement {
    const room = this.#rooms.get(code)
    if (!room) return rejected('not-found', 'This room is unavailable. Check the invite or ask the host for a new one.')
    if (guest.room && guest.room !== room) return rejected('already-in-room', 'Leave your current room first.')

    if (findSeat(room, guest) || (role === 'spectator' && room.spectators.has(guest))) return updated

    if (role === 'player') {
      if (room.hand) return rejected('seating-closed', 'Seating is closed. You can still watch.')
      if (room.seats.length >= MAX_PLAYERS) return rejected('room-full', 'All eight seats are taken. You can still watch.')

      let seatId = 0
      while (room.seats.some((seat) => seat.seatId === seatId)) seatId++
      room.spectators.delete(guest)
      room.seats.push({ seatId, guest, ready: false })
      this.#resetReady(room)
    } else {
      room.spectators.add(guest)
    }

    guest.room = room
    this.#publish(room)
    return updated
  }

  #leaveRoom(guest: Guest): void {
    const room = guest.room
    if (!room) return

    guest.room = undefined
    room.spectators.delete(guest)
    const seatIndex = room.seats.findIndex((seat) => seat.guest === guest)
    if (seatIndex >= 0) {
      room.seats.splice(seatIndex, 1)
      if (!room.hand) this.#resetReady(room)
    }

    if (guest.connectionId) this.#sendSnapshot(guest.connectionId, null)
    this.#publish(room)
  }

  #scheduleGuestExpiry(guest: Guest, delay: number): void {
    guest.expiry = setTimeout(() => {
      this.#leaveRoom(guest)
      this.#credentials.delete(guest.reconnectCredential)
    }, delay).unref()
  }

  #resetReady(room: Room): void {
    room.lobbyVersion++
    for (const seat of room.seats) seat.ready = false
  }

  #publish(room: Room): void {
    room.revision++
    if (room.seats.some((seat) => seat.guest.connectionId !== undefined)) {
      clearTimeout(room.expiry)
      room.expiry = undefined
    } else {
      room.expiry ??= setTimeout(() => this.#expireRoom(room), IDLE_ROOM_MS).unref()
    }

    for (const guest of [...room.seats.map((seat) => seat.guest), ...room.spectators]) {
      if (guest.connectionId) this.#sendSnapshot(guest.connectionId, projectRoom(room, guest))
    }
  }

  #expireRoom(room: Room): void {
    this.#rooms.delete(room.code)
    for (const guest of [...room.seats.map((seat) => seat.guest), ...room.spectators]) {
      guest.room = undefined
      if (guest.connectionId) this.#sendSnapshot(guest.connectionId, null)
      else {
        clearTimeout(guest.expiry)
        this.#credentials.delete(guest.reconnectCredential)
      }
    }
  }
}
