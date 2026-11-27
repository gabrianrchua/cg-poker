import { randomBytes, randomInt } from 'node:crypto'

import {
  DEFAULT_MATCH_SETTINGS,
  MAX_PLAYERS,
  MIN_PLAYERS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  type BettingAction,
  type CommandErrorCode,
  type GuestIdentity,
  type LobbyAcknowledgement,
  type LobbyCommand,
  type RoomSnapshot,
  type WithdrawalReason,
} from '@cg-poker/shared'

import { chooseBotAction } from '../bots/strategy.js'
import {
  applyBettingAction, getLegalActions, settleHand, shuffleDeck, startHand,
  type Card, type HandState, type StartHandInput,
} from '../game-engine/index.js'
import {
  canDealNext, canStart, findHost, findSeat, retiredChips, seatDisplayName,
  type Guest, type HumanSeat, type Room, type RoomHand, type RoomMatch, type Seat,
} from './model.js'
import { projectRoom, projectRoomEntry } from './views.js'

const SEAT_RECONNECT_MS = 60_000
const IDLE_ROOM_MS = 15 * 60_000
const COMMAND_HISTORY_LIMIT = 128
const BOT_THINK_MS = 650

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
  readonly #chooseButton: (upperBound: number) => number

  constructor(
    sendSnapshot: (connectionId: string, snapshot: RoomSnapshot | null) => void,
    dealDeck = () => shuffleDeck(randomInt),
    chooseButton: (upperBound: number) => number = randomInt,
  ) {
    this.#sendSnapshot = sendSnapshot
    this.#dealDeck = dealDeck
    this.#chooseButton = chooseButton
  }

  connect(connectionId: string, credential?: string): { guest: GuestIdentity | null; previousConnectionId?: string } {
    const guest = credential ? this.#credentials.get(credential) : undefined
    if (!guest) return { guest: null }

    const seat = guest.room && findSeat(guest.room, guest)
    if (guest.room && seat?.reconnectUntil != null && seat.reconnectUntil <= Date.now()) {
      this.#expireDueSeats(guest.room)
      return { guest: null }
    }

    const previousConnectionId = guest.connectionId
    if (previousConnectionId) this.#connections.delete(previousConnectionId)
    clearTimeout(guest.expiry)
    guest.expiry = undefined
    if (seat) seat.reconnectUntil = null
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
    if (seat) seat.reconnectUntil = Date.now() + SEAT_RECONNECT_MS
    this.#scheduleGuestExpiry(guest, seat ? SEAT_RECONNECT_MS : IDLE_ROOM_MS)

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
    for (const room of this.#rooms.values()) {
      clearTimeout(room.expiry)
      clearTimeout(room.botTurn?.timer)
    }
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
    this.#expireDueSeats(room)

    const seat = findSeat(room, guest)
    if (command.type === 'room.leave') {
      this.#leaveRoom(guest, 'left')
      return updated
    }

    if (command.type === 'table.act') {
      if (!seat) return rejected('player-required', 'Only seated players can bet.')
      return this.#act(room, seat.seatId, command)
    }

    if (command.type === 'table.deal-next') {
      if (!seat) return rejected('player-required', 'Only players still in the match can deal.')
      return this.#dealNext(room, command.handId)
    }

    if (room.match) return rejected('seating-closed', 'The first hand has already been dealt.')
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

    if (findHost(room) !== seat) return rejected('host-required', 'Only the host can do that.')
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

    if (command.type === 'room.add-bot' || command.type === 'room.remove-bot') {
      if (command.type === 'room.add-bot') {
        if (room.seats.length >= MAX_PLAYERS) return rejected('room-full', 'All eight seats are taken.')
        let number = 1
        while (room.seats.some((seat) => seat.kind === 'bot' && seat.displayName === `Bot ${number}`)) number++
        room.seats.push({ kind: 'bot', seatId: freeSeatId(room), displayName: `Bot ${number}` })
      } else {
        const bot = room.seats.find((seat) => seat.kind === 'bot' && seat.seatId === command.seatId)
        if (!bot) return rejected('bot-not-found', 'There is no bot in that seat.')
        this.#removeSeat(room, bot)
      }
      this.#resetReady(room)
      this.#publish(room)
      return updated
    }

    if (!canStart(room, guest)) return rejected('not-ready', 'Fill at least two seats and make sure every human player is connected and ready.')
    room.match = {
      totalChips: room.seats.length * room.settings.startingStack,
      exits: [],
      hand: this.#deal(
        room,
        room.seats.map(({ seatId }) => ({ seatId, stack: room.settings.startingStack })),
        { kind: 'first-hand', buttonSeatId: room.seats[this.#chooseButton(room.seats.length)]!.seatId },
        1,
      ),
      outcome: null,
    }
    this.#finishHand(room, room.match)
    this.#publish(room)
    return updated
  }

  #dealNext(room: Room, handId: number): LobbyAcknowledgement {
    const match = room.match
    if (!match || match.hand.handId !== handId) return rejected('stale-hand', 'The hand has changed. Check the current table.')
    if (match.outcome) return rejected('match-finished', 'This match has ended.')
    const { settlement, state } = match.hand
    if (!settlement) return rejected('hand-in-progress', 'Finish the current hand before dealing again.')
    if (!canDealNext(room)) return rejected('reconnect-pending', 'Wait for disconnected players to reconnect or for their seats to expire.')

    const stacks = settlement.stacks.filter(({ seatId }) => room.seats.some((seat) => seat.seatId === seatId))
    match.hand = this.#deal(room, stacks, { kind: 'next-hand', previous: state.positions }, handId + 1)
    this.#finishHand(room, match)
    this.#publish(room)
    return updated
  }

  #deal(room: Room, seats: StartHandInput['seats'], button: StartHandInput['button'], handId: number): RoomHand {
    const state = startHand({
      seats,
      button,
      deck: this.#dealDeck(),
      settings: room.settings,
    })
    return {
      handId,
      turnId: 1,
      state,
      participants: new Map(room.seats.map((seat) => [seat.seatId, { displayName: seatDisplayName(seat), kind: seat.kind }])),
      lastAction: null,
      settlement: state.phase.kind === 'betting' ? null : settleHand(state),
    }
  }

  #act(room: Room, seatId: number, command: { handId: number; turnId: number; action: BettingAction }): LobbyAcknowledgement {
    const match = room.match
    const hand = match?.hand
    if (!match || !hand || hand.settlement || command.handId !== hand.handId || command.turnId !== hand.turnId) {
      return rejected('stale-turn', 'This turn has ended. Check the current table before trying again.')
    }

    const result = applyBettingAction(hand.state, seatId, command.action)
    if (!result.accepted) return rejected('illegal-action', result.reason === 'out-of-turn'
      ? 'It is another player’s turn.'
      : 'That action is unavailable. Check the current betting options.')

    this.#commitAction(match, seatId, command.action, result.state, null)
    this.#advanceWithdrawals(room, match)
    this.#publish(room)
    return updated
  }

  #commitAction(match: RoomMatch, seatId: number, action: BettingAction, state: HandState, automatic: WithdrawalReason | null): void {
    const hand = match.hand
    const before = hand.state.players.find((player) => player.seatId === seatId)!
    const after = state.players.find((player) => player.seatId === seatId)!
    match.hand = {
      ...hand,
      state,
      turnId: hand.turnId + 1,
      lastAction: { seatId, action, chipsPaid: before.stack - after.stack, street: hand.state.street, automatic },
      settlement: state.phase.kind === 'betting' ? null : settleHand(state),
    }
  }

  #advanceWithdrawals(room: Room, match: RoomMatch): void {
    let { state } = match.hand
    while (state.phase.kind === 'betting') {
      const { actingSeatId } = state.phase
      const seat = room.seats.find(({ seatId }) => seatId === actingSeatId)!
      if (seat.kind !== 'human' || !seat.withdrawal) break
      const check = getLegalActions(state, actingSeatId).some(({ kind }) => kind === 'check')
      const action = { kind: check ? 'check' : 'fold' } as const
      const result = applyBettingAction(state, actingSeatId, action)
      if (!result.accepted) throw new Error('Automatic action failed.')
      this.#commitAction(match, actingSeatId, action, result.state, seat.withdrawal)
      state = result.state
    }
    this.#finishHand(room, match)
  }

  #finishHand(room: Room, match: RoomMatch): void {
    const { settlement } = match.hand
    if (!settlement) return
    for (const seat of [...room.seats]) {
      const stack = settlement.stacks.find(({ seatId }) => seatId === seat.seatId)!.stack
      if (seat.kind === 'human' && seat.withdrawal) {
        this.#recordExit(room, match, seat, seat.withdrawal, stack)
      } else if (stack === 0) {
        this.#recordExit(room, match, seat, 'busted', 0)
        if (seat.kind === 'human') {
          room.spectators.add(seat.guest)
          if (!seat.guest.connectionId) this.#scheduleGuestExpiry(seat.guest, IDLE_ROOM_MS)
        }
      }
    }
    this.#finishMatch(room, match)
  }

  #finishMatch(room: Room, match: RoomMatch): void {
    if (match.outcome) return
    const [lastSeat] = room.seats
    if (!lastSeat) match.outcome = { kind: 'closed' }
    else if (room.seats.length === 1) match.outcome = { kind: 'winner', seatId: lastSeat.seatId }
    else if (!findHost(room)) match.outcome = { kind: 'bots-remaining' }
  }

  #recordExit(room: Room, match: RoomMatch, seat: Seat, reason: WithdrawalReason | 'busted', chips: number): void {
    this.#removeSeat(room, seat)
    match.exits.push({ seatId: seat.seatId, displayName: seatDisplayName(seat), reason, retiredChips: chips })
  }

  #createRoom(guest: Guest): LobbyAcknowledgement {
    if (guest.room) return rejected('already-in-room', 'Leave your current room first.')

    let code: string
    do {
      code = Array.from({ length: ROOM_CODE_LENGTH }, () => ROOM_CODE_ALPHABET.charAt(randomInt(ROOM_CODE_ALPHABET.length))).join('')
    } while (this.#rooms.has(code))

    const room: Room = {
      code,
      seats: [{ kind: 'human', seatId: 0, guest, ready: false, reconnectUntil: null, withdrawal: null }],
      spectators: new Set(),
      match: undefined,
      settings: { ...DEFAULT_MATCH_SETTINGS },
      revision: 0,
      lobbyVersion: 0,
      expiry: undefined,
      botTurn: undefined,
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
      if (room.match) return rejected('seating-closed', 'Seating is closed. You can still watch.')
      if (room.seats.length >= MAX_PLAYERS) return rejected('room-full', 'All eight seats are taken. You can still watch.')

      room.spectators.delete(guest)
      room.seats.push({ kind: 'human', seatId: freeSeatId(room), guest, ready: false, reconnectUntil: null, withdrawal: null })
      this.#resetReady(room)
    } else {
      room.spectators.add(guest)
    }

    guest.room = room
    this.#publish(room)
    return updated
  }

  #leaveRoom(guest: Guest, reason: WithdrawalReason): void {
    const room = guest.room
    if (!room) return

    this.#detachGuest(room, guest, reason)
    this.#afterMembershipChange(room)
  }

  #detachGuest(room: Room, guest: Guest, reason: WithdrawalReason): void {
    const seat = findSeat(room, guest)
    guest.room = undefined
    room.spectators.delete(guest)
    if (seat) {
      const match = room.match
      if (!match) {
        this.#removeSeat(room, seat)
        if (!findHost(room)) room.seats.length = 0
        this.#resetReady(room)
      } else if (match.outcome) {
        this.#removeSeat(room, seat)
      } else if (match.hand.settlement) {
        const stack = match.hand.settlement.stacks.find(({ seatId }) => seatId === seat.seatId)!.stack
        this.#recordExit(room, match, seat, reason, stack)
      } else {
        // Preserve hand eligibility until the engine settles, while ending guest control immediately.
        seat.reconnectUntil = null
        seat.withdrawal = reason
      }
    }

    if (guest.connectionId) this.#sendSnapshot(guest.connectionId, null)
  }

  #afterMembershipChange(room: Room): void {
    const { match } = room
    if (match?.hand.settlement) this.#finishMatch(room, match)
    else if (match) this.#advanceWithdrawals(room, match)
    this.#publish(room)
  }

  #removeSeat(room: Room, seat: Seat): void {
    room.seats.splice(room.seats.indexOf(seat), 1)
  }

  #scheduleGuestExpiry(guest: Guest, delay: number): void {
    clearTimeout(guest.expiry)
    guest.expiry = setTimeout(() => this.#expireGuest(guest), delay).unref()
  }

  #expireGuest(guest: Guest): void {
    const room = guest.room
    const seat = room && findSeat(room, guest)
    if (room && seat?.reconnectUntil != null) {
      const remaining = seat.reconnectUntil - Date.now()
      if (remaining > 0) this.#scheduleGuestExpiry(guest, remaining)
      else this.#expireDueSeats(room)
      return
    }

    this.#forgetGuest(guest)
    this.#leaveRoom(guest, 'timeout')
  }

  #expireDueSeats(room: Room): void {
    const now = Date.now()
    const expired = room.seats.filter((seat): seat is HumanSeat =>
      seat.kind === 'human' && seat.reconnectUntil !== null && seat.reconnectUntil <= now)
    if (expired.length === 0) return

    // Mark every elapsed reservation before any automatic turn can settle the hand.
    for (const { guest } of expired) {
      this.#forgetGuest(guest)
      this.#detachGuest(room, guest, 'timeout')
    }
    this.#afterMembershipChange(room)
  }

  #forgetGuest(guest: Guest): void {
    clearTimeout(guest.expiry)
    guest.expiry = undefined
    this.#credentials.delete(guest.reconnectCredential)
  }

  #resetReady(room: Room): void {
    room.lobbyVersion++
    for (const seat of room.seats) if (seat.kind === 'human') seat.ready = false
  }

  #publish(room: Room): void {
    if (room.match) assertChipSupply(room.match)
    room.revision++
    if (room.seats.some((seat) => seat.kind === 'human' && !seat.withdrawal && seat.guest.connectionId !== undefined)) {
      clearTimeout(room.expiry)
      room.expiry = undefined
    } else {
      room.expiry ??= setTimeout(() => this.#expireRoom(room), IDLE_ROOM_MS).unref()
    }

    for (const guest of roomGuests(room)) {
      if (guest.connectionId) this.#sendSnapshot(guest.connectionId, projectRoom(room, guest))
    }
    this.#scheduleBotTurn(room)
  }

  #scheduleBotTurn(room: Room): void {
    const hand = room.match?.hand
    if (room.botTurn && room.botTurn.hand === hand) return
    clearTimeout(room.botTurn?.timer)
    room.botTurn = undefined

    if (!hand || hand.state.phase.kind !== 'betting') return
    const { actingSeatId } = hand.state.phase
    if (!room.seats.some((seat) => seat.seatId === actingSeatId && seat.kind === 'bot')) return

    const timer = setTimeout(() => {
      if (room.botTurn?.timer !== timer || this.#rooms.get(room.code) !== room || room.match?.hand !== hand) return
      room.botTurn = undefined
      const player = hand.state.players.find((seat) => seat.seatId === actingSeatId)!
      const action = chooseBotAction({
        holeCards: player.holeCards,
        board: hand.state.board,
        legalActions: getLegalActions(hand.state, actingSeatId),
        stack: player.stack,
        committedThisStreet: player.committedThisStreet,
        pot: hand.state.players.reduce((total, seat) => total + seat.committedThisHand, 0),
        bigBlind: room.settings.bigBlind,
      })
      this.#act(room, actingSeatId, { handId: hand.handId, turnId: hand.turnId, action })
    }, BOT_THINK_MS).unref()
    room.botTurn = { hand, timer }
  }

  #expireRoom(room: Room): void {
    clearTimeout(room.botTurn?.timer)
    this.#rooms.delete(room.code)
    for (const guest of roomGuests(room)) {
      guest.room = undefined
      if (guest.connectionId) this.#sendSnapshot(guest.connectionId, null)
      else this.#forgetGuest(guest)
    }
  }
}

function freeSeatId(room: Room): number {
  let seatId = 0
  while (room.seats.some((seat) => seat.seatId === seatId)) seatId++
  return seatId
}

function roomGuests(room: Room): Guest[] {
  return [
    ...room.seats.filter((seat): seat is HumanSeat => seat.kind === 'human' && !seat.withdrawal).map((seat) => seat.guest),
    ...room.spectators,
  ]
}

function assertChipSupply(match: RoomMatch): void {
  const { state, settlement } = match.hand
  const tableChips = settlement
    ? settlement.stacks.reduce((total, { seatId, stack }) => total + (match.exits.some((exit) => exit.seatId === seatId) ? 0 : stack), 0)
    : state.players.reduce((total, { stack, committedThisHand }) => total + stack + committedThisHand, 0)
  if (tableChips + retiredChips(match) !== match.totalChips) throw new Error('Match chip supply changed.')
}
