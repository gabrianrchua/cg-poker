import { randomBytes, randomInt, randomUUID } from 'node:crypto'

import {
  DEFAULT_MATCH_SETTINGS,
  DEFAULT_MAX_PLAYERS,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
  type BettingAction,
  type CommandErrorCode,
  type GuestIdentity,
  type LobbyAcknowledgement,
  type LobbyCommand,
  type MatchSettings,
  type PublicRoom,
  type RoomSnapshot,
  type WithdrawalReason,
} from '@cg-poker/shared'

import { chooseBotAction } from '../bots/strategy.js'
import {
  applyBettingAction, getLegalActions, settleHand, shuffleDeck, startHand,
  type Card, type HandState, type StartHandInput,
} from '../game-engine/index.js'
import {
  canDealNext, canStart, findHost, findReservation, findSeat, freeSeatId, lateSeatingOpen, newHumanSeat,
  retiredChips, seatDisplayName, totalChips,
  type BotSeat, type Guest, type HumanSeat, type ReplacementProposal, type Room, type RoomHand, type RoomMatch, type Seat,
} from './model.js'
import { prepareRoomSnapshot, projectPublicRoom, projectRoomEntry } from './views.js'

const SEAT_RECONNECT_MS = 60_000
const IDLE_ROOM_MS = 15 * 60_000
const COMMAND_HISTORY_LIMIT = 128
const BOT_THINK_MS = 650

const updated = { ok: true, result: { kind: 'updated' } } as const satisfies LobbyAcknowledgement

interface LobbyOptions {
  dealDeck?: () => readonly Card[]
  chooseButton?: (upperBound: number) => number
  onPublicRoomChange?: (code: string, summary: PublicRoom | undefined) => void
}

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
  readonly #onPublicRoomChange: LobbyOptions['onPublicRoomChange']

  constructor(
    sendSnapshot: (connectionId: string, snapshot: RoomSnapshot | null) => void,
    { dealDeck = () => shuffleDeck(randomInt), chooseButton = randomInt, onPublicRoomChange }: LobbyOptions = {},
  ) {
    this.#sendSnapshot = sendSnapshot
    this.#dealDeck = dealDeck
    this.#chooseButton = chooseButton
    this.#onPublicRoomChange = onPublicRoomChange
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
    if (guest.room && seat?.reconnectUntil != null) {
      seat.reconnectUntil = null
      guest.room.replacement = null
    }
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
    if (room && seat) {
      seat.reconnectUntil = Date.now() + SEAT_RECONNECT_MS
      room.replacement = null
    } else if (room) {
      this.#cancelReservation(room, guest)
    }
    this.#scheduleGuestExpiry(guest, seat ? SEAT_RECONNECT_MS : IDLE_ROOM_MS)

    if (room) this.#publish(room)
  }

  isInRoom(connectionId: string): boolean {
    return this.#connections.get(connectionId)?.room !== undefined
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
        return this.#createRoom(guest, command)
      case 'room.inspect': {
        const room = this.#rooms.get(command.code)
        return room
          ? { ok: true, result: { kind: 'room-entry', entry: projectRoomEntry(room, guest) } }
          : rejected('not-found', 'This room is unavailable. Check the invite or ask the host for a new one.')
      }
      case 'room.enter':
        return this.#enterRoom(guest, command)
      case 'room.takeover':
        return this.#requestTakeover(guest, command.code, command.seatId)
    }

    const room = guest.room
    if (!room || room.code !== command.code) return rejected('not-in-room', 'You are not in this room.')
    this.#expireDueSeats(room)

    const seat = findSeat(room, guest)
    if (command.type === 'room.set-visibility') {
      if (!seat || findHost(room) !== seat) return rejected('host-required', 'Only the host can change room visibility.')
      if (room.match?.outcome) return rejected('match-finished', 'This match has ended.')
      if (room.visibility !== command.visibility) {
        room.visibility = command.visibility
        this.#publish(room)
      }
      return updated
    }

    if (command.type === 'room.leave') {
      if (command.expectedRole === 'spectator' && seat) {
        return rejected('seat-changed', 'You now have a seat. Confirm leaving as a player to give it up.')
      }
      this.#leaveRoom(guest, 'left')
      return updated
    }

    if (command.type === 'room.cancel-takeover' || command.type === 'room.cancel-late-seat') {
      const kind = command.type === 'room.cancel-takeover' ? 'takeover' : 'late-seat'
      if (this.#cancelReservation(room, guest, kind)) this.#publish(room)
      return updated
    }

    if (command.type === 'room.propose-replacement' || command.type === 'room.vote-replacement') {
      if (!seat) return rejected('player-required', 'Only seated players can propose or vote on a replacement.')
      if (room.match?.outcome) return rejected('match-finished', 'This match has ended.')
      return command.type === 'room.propose-replacement'
        ? this.#proposeReplacement(room, seat, command.seatId, command.reconnectUntil)
        : this.#voteReplacement(room, seat, command.proposalId, command.vote)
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
    const hostOnly = command.type !== 'room.ready' || command.settings !== undefined
    if (hostOnly && findHost(room) !== seat) return rejected('host-required', 'Only the host can do that.')
    switch (command.type) {
      case 'room.ready': {
        const settingsChanged = command.settings !== undefined && this.#updateSettings(room, command.settings)
        if (seat.ready === command.ready && !settingsChanged) return updated
        seat.ready = command.ready
        break
      }
      case 'room.settings':
        if (!this.#updateSettings(room, command.settings)) return updated
        break
      case 'room.set-max-players': {
        const { maxPlayers } = command
        if (maxPlayers === room.maxPlayers) return updated
        const humanCount = room.seats.filter((seat) => seat.kind === 'human').length
        if (maxPlayers < humanCount) {
          return rejected('too-many-human-players', `At least ${humanCount} seats are needed for the current human players.`)
        }
        const overflow = room.seats.length - maxPlayers
        if (overflow > 0) {
          const bots = room.seats.filter((seat) => seat.kind === 'bot')
            .sort((left, right) => right.seatId - left.seatId)
          for (const bot of bots.slice(0, overflow)) this.#removeSeat(room, bot)
        }
        room.maxPlayers = maxPlayers
        room.lobbyVersion++
        break
      }
      case 'room.add-bot': {
        const seatId = freeSeatId(room)
        if (seatId === undefined) return rejected('room-full', 'All seats are taken.')
        room.seats.push(newBotSeat(room, seatId))
        room.lobbyVersion++
        break
      }
      case 'room.remove-bot': {
        const bot = room.seats.find((seat) => seat.kind === 'bot' && seat.seatId === command.seatId)
        if (!bot) return rejected('bot-not-found', 'There is no bot in that seat.')
        this.#removeSeat(room, bot)
        room.lobbyVersion++
        break
      }
    }
    this.#publish(room)
    return updated
  }

  #updateSettings(room: Room, settings: MatchSettings): boolean {
    const { startingStack, smallBlind, bigBlind } = settings
    if (room.settings.startingStack === startingStack && room.settings.smallBlind === smallBlind
        && room.settings.bigBlind === bigBlind) return false
    room.settings = settings
    room.lobbyVersion++
    return true
  }

  #startMatch(room: Room): void {
    room.match = {
      initialChips: room.seats.length * room.settings.startingStack,
      exits: [],
      lateEntries: [],
      nextStacks: new Map(),
      seatedGuests: new Set(room.seats.flatMap((seat) => seat.kind === 'human' ? [seat.guest] : [])),
      eliminatedGuests: new Set(),
      hand: this.#deal(
        room,
        room.seats.map(({ seatId }) => ({ seatId, stack: room.settings.startingStack })),
        { kind: 'first-hand', buttonSeatId: room.seats[this.#chooseButton(room.seats.length)]!.seatId },
        1,
      ),
      outcome: null,
    }
    this.#finishHand(room, room.match)
  }

  #dealNext(room: Room, handId: number): LobbyAcknowledgement {
    const match = room.match
    if (!match || match.hand.handId !== handId) return rejected('stale-hand', 'The hand has changed. Check the current table.')
    if (match.outcome) return rejected('match-finished', 'This match has ended.')
    const { settlement, state } = match.hand
    if (!settlement) return rejected('hand-in-progress', 'Finish the current hand before dealing again.')
    if (!canDealNext(room)) return rejected('reconnect-pending', 'Wait for disconnected players to reconnect or for their seats to expire.')

    const stacks = Array.from(match.nextStacks, ([seatId, stack]) => ({ seatId, stack }))
    match.hand = this.#deal(room, stacks, { kind: 'next-hand', previous: state.positions }, handId + 1)
    match.nextStacks.clear()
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
      departures: new Map(),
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
      lastAction: {
        seatId, displayName: hand.participants.get(seatId)!.displayName, action,
        chipsPaid: before.stack - after.stack, street: hand.state.street, automatic,
      },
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
    for (const { seatId, stack } of settlement.stacks) match.nextStacks.set(seatId, stack)
    for (const seat of [...room.seats]) {
      if (seat.kind === 'human' && seat.withdrawal) {
        this.#recordExit(room, match, seat, seat.withdrawal)
      } else if (match.nextStacks.get(seat.seatId) === 0) {
        this.#recordExit(room, match, seat, 'busted')
        if (seat.kind === 'human') {
          room.spectators.add(seat.guest)
          if (!seat.guest.connectionId) this.#scheduleGuestExpiry(seat.guest, IDLE_ROOM_MS)
        }
      }
    }
    this.#finishMatch(room, match)
    for (const [seatId, { guest, kind }] of room.reservations) {
      if (!guest.connectionId || !room.spectators.has(guest) || match.eliminatedGuests.has(guest)) continue
      if (kind === 'late-seat') {
        if (lateSeatingOpen(match)) this.#admitLateSeat(room, match, seatId, guest)
        continue
      }
      const bot = room.seats.find((seat): seat is BotSeat => seat.kind === 'bot' && seat.seatId === seatId)
      if (bot) this.#claimBot(room, bot, guest)
    }
    room.reservations.clear()
  }

  #finishMatch(room: Room, match: RoomMatch): void {
    if (match.outcome) return
    const [lastSeat] = room.seats
    if (!lastSeat) match.outcome = { kind: 'closed' }
    else if (room.seats.length === 1) match.outcome = { kind: 'winner', seatId: lastSeat.seatId, displayName: seatDisplayName(lastSeat) }
    else if (!findHost(room)) match.outcome = { kind: 'bots-remaining' }
    if (match.outcome) {
      room.replacement = null
      room.reservations.clear()
    }
  }

  #recordExit(room: Room, match: RoomMatch, seat: Seat, reason: WithdrawalReason | 'busted'): void {
    const { seatId } = seat
    const chips = match.nextStacks.get(seatId)!
    if (seat.kind === 'human' && chips === 0) match.eliminatedGuests.add(seat.guest)
    match.nextStacks.delete(seatId)
    if (match.hand.participants.has(seatId) && !match.hand.departures.has(seatId)) match.hand.departures.set(seatId, reason)
    this.#removeSeat(room, seat)
    match.exits.push({ seatId, displayName: seatDisplayName(seat), reason, retiredChips: chips })
  }

  #createRoom(guest: Guest, {
    visibility = 'private', maxPlayers = DEFAULT_MAX_PLAYERS,
  }: Extract<LobbyCommand, { type: 'room.create' }>): LobbyAcknowledgement {
    if (guest.room) return rejected('already-in-room', 'Leave your current room first.')

    let code: string
    do {
      code = Array.from({ length: ROOM_CODE_LENGTH }, () => ROOM_CODE_ALPHABET.charAt(randomInt(ROOM_CODE_ALPHABET.length))).join('')
    } while (this.#rooms.has(code))

    const room: Room = {
      code,
      visibility,
      maxPlayers,
      seats: [newHumanSeat(0, guest)],
      spectators: new Set(),
      reservations: new Map(),
      replacement: null,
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

  #enterRoom(guest: Guest, { code, role, publicOnly }: Extract<LobbyCommand, { type: 'room.enter' }>): LobbyAcknowledgement {
    const room = this.#rooms.get(code)
    if (!room) return rejected('not-found', 'This room is unavailable. Check the invite or ask the host for a new one.')
    if (guest.room && guest.room !== room) return rejected('already-in-room', 'Leave your current room first.')
    this.#expireDueSeats(room)
    if (publicOnly && !projectPublicRoom(room)) return rejected('not-found', 'This room is no longer listed. If you have an invite, you can still use it.')

    if (findSeat(room, guest) || (role === 'spectator' && room.spectators.has(guest))) return updated

    if (role === 'player') {
      const { match } = room
      if (match && !lateSeatingOpen(match)) return rejected('seating-closed', 'The window for fresh seats has closed. You can still watch.')
      if (match?.seatedGuests.has(guest)) return rejected('late-seat-ineligible', 'Fresh seats are for guests who haven’t held a seat in this match.')
      const reservation = findReservation(room, guest)
      if (reservation?.[1].kind === 'late-seat') return updated
      if (reservation) return rejected('seat-reserved', 'Cancel your existing reservation before requesting another seat.')
      const seatId = freeSeatId(room)
      if (seatId === undefined) return rejected('room-full', 'All seats are taken or reserved. You can still watch.')

      if (!match) this.#seatGuest(room, seatId, guest)
      else if (match.hand.settlement) this.#admitLateSeat(room, match, seatId, guest)
      else {
        room.reservations.set(seatId, { kind: 'late-seat', guest })
        room.spectators.add(guest)
      }
    } else {
      room.spectators.add(guest)
    }

    guest.room = room
    this.#publish(room)
    return updated
  }

  #admitLateSeat(room: Room, match: RoomMatch, seatId: number, guest: Guest): void {
    const chips = room.settings.startingStack
    match.nextStacks.set(seatId, chips)
    match.lateEntries.push({ seatId, displayName: guest.displayName, chips, afterHandId: match.hand.handId })
    this.#seatGuest(room, seatId, guest)
  }

  #seatGuest(room: Room, seatId: number, guest: Guest): void {
    room.seats.push(newHumanSeat(seatId, guest, room.match?.hand.handId))
    room.spectators.delete(guest)
    room.reservations.delete(seatId)
    guest.room = room
    room.replacement = null
    if (room.match) room.match.seatedGuests.add(guest)
    else room.lobbyVersion++
  }

  #requestTakeover(guest: Guest, code: string, seatId: number): LobbyAcknowledgement {
    const room = this.#rooms.get(code)
    if (!room) return rejected('not-found', 'This room is unavailable. Check the invite or ask the host for a new one.')
    this.#expireDueSeats(room)
    if (guest.room && (guest.room !== room || !room.spectators.has(guest))) {
      return rejected('already-in-room', 'Only guests who are out of the room or spectating can take over a bot.')
    }
    if (room.match?.outcome) return rejected('match-finished', 'This match has ended.')
    if (room.match?.eliminatedGuests.has(guest)) {
      return rejected('takeover-unavailable', 'You are out of chips for this match. You can still watch.')
    }
    if (room.reservations.has(seatId) || findReservation(room, guest)) {
      return rejected('takeover-pending', 'There is already a takeover reserved for this seat or guest.')
    }
    const bot = room.seats.find((seat): seat is BotSeat => seat.kind === 'bot' && seat.seatId === seatId)
    if (!bot) return rejected('takeover-unavailable', 'That bot seat is no longer available.')

    guest.room = room
    if (room.match && !room.match.hand.settlement) {
      room.spectators.add(guest)
      room.reservations.set(seatId, { kind: 'takeover', guest })
    } else {
      this.#claimBot(room, bot, guest)
    }
    this.#publish(room)
    return updated
  }

  #claimBot(room: Room, bot: BotSeat, guest: Guest): void {
    this.#removeSeat(room, bot)
    this.#seatGuest(room, bot.seatId, guest)
  }

  #cancelReservation(room: Room, guest: Guest, kind?: 'takeover' | 'late-seat'): boolean {
    const reservation = findReservation(room, guest)
    return reservation !== undefined && (kind === undefined || reservation[1].kind === kind) && room.reservations.delete(reservation[0])
  }

  #proposeReplacement(room: Room, proposer: HumanSeat, seatId: number, reconnectUntil: number): LobbyAcknowledgement {
    if (room.replacement) return rejected('replacement-active', 'There is already a replacement vote in progress.')
    const target = room.seats.find((seat): seat is HumanSeat => seat.kind === 'human' && seat.seatId === seatId)
    if (!target || target.guest.connectionId || target.reconnectUntil !== reconnectUntil || target.withdrawal) {
      return rejected('replacement-unavailable', 'That player no longer has a disconnected seat to replace.')
    }
    const eligible = new Set(room.seats.filter((seat) => seat.kind === 'human'
      && seat.guest.connectionId !== undefined && !seat.withdrawal).map(({ seatId }) => seatId))
    const proposal: ReplacementProposal = {
      proposalId: randomUUID(), target, proposerSeatId: proposer.seatId, eligible, approvals: new Set([proposer.seatId]),
    }
    if (eligible.size === 1) return this.#replaceHuman(room, target)
    room.replacement = proposal
    this.#publish(room)
    return updated
  }

  #voteReplacement(room: Room, voter: HumanSeat, proposalId: string, vote: 'approve' | 'reject'): LobbyAcknowledgement {
    const proposal = room.replacement
    if (!proposal || proposal.proposalId !== proposalId || !proposal.eligible.has(voter.seatId)) {
      return rejected('replacement-stale', 'This replacement vote has ended. Check the current table.')
    }
    if (vote === 'reject') {
      room.replacement = null
    } else {
      if (proposal.approvals.has(voter.seatId)) return updated
      proposal.approvals.add(voter.seatId)
      if (proposal.approvals.size === proposal.eligible.size) return this.#replaceHuman(room, proposal.target)
    }
    this.#publish(room)
    return updated
  }

  #replaceHuman(room: Room, target: HumanSeat): LobbyAcknowledgement {
    const index = room.seats.indexOf(target)
    if (index < 0 || target.guest.connectionId || target.withdrawal || target.reconnectUntil === null) {
      room.replacement = null
      this.#publish(room)
      return rejected('replacement-unavailable', 'That player no longer has a disconnected seat to replace.')
    }
    const bot = newBotSeat(room, target.seatId)
    room.seats[index] = bot
    room.replacement = null
    room.spectators.add(target.guest)
    this.#scheduleGuestExpiry(target.guest, IDLE_ROOM_MS)

    const match = room.match
    if (!match) room.lobbyVersion++
    else if (!match.hand.settlement) {
      const participants = new Map(match.hand.participants)
      participants.set(bot.seatId, { kind: bot.kind, displayName: bot.displayName })
      match.hand = { ...match.hand, participants }
    }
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
    this.#cancelReservation(room, guest)
    if (seat) {
      room.replacement = null
      const match = room.match
      if (!match) {
        this.#removeSeat(room, seat)
        if (!findHost(room)) room.seats.length = 0
        room.lobbyVersion++
      } else if (match.outcome) {
        this.#removeSeat(room, seat)
      } else if (match.hand.settlement) {
        this.#recordExit(room, match, seat, reason)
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
    if (seat.kind === 'human') room.replacement = null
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

  #publish(room: Room): void {
    if (canStart(room)) this.#startMatch(room)
    if (room.match) assertChipSupply(room.match)
    room.revision++
    const recipients = seatedGuests(room).filter((guest) => guest.connectionId !== undefined)
    if (recipients.length > 0) {
      clearTimeout(room.expiry)
      room.expiry = undefined
    } else {
      room.expiry ??= setTimeout(() => this.#expireRoom(room), IDLE_ROOM_MS).unref()
    }

    let spectatorCount = 0
    for (const spectator of room.spectators) {
      if (spectator.connectionId === undefined) continue
      spectatorCount++
      recipients.push(spectator)
    }
    if (recipients.length > 0) {
      const snapshotFor = prepareRoomSnapshot(room, spectatorCount)
      for (const guest of recipients) {
        if (guest.connectionId) this.#sendSnapshot(guest.connectionId, snapshotFor(guest))
      }
    }
    this.#onPublicRoomChange?.(room.code, projectPublicRoom(room))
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
    this.#onPublicRoomChange?.(room.code, undefined)
    for (const guest of [...seatedGuests(room), ...room.spectators]) {
      guest.room = undefined
      if (guest.connectionId) this.#sendSnapshot(guest.connectionId, null)
      else this.#forgetGuest(guest)
    }
  }
}

function newBotSeat(room: Room, seatId: number): BotSeat {
  let number = 1
  while (room.seats.some((seat) => seat.kind === 'bot' && seat.displayName === `Bot ${number}`)) number++
  return { kind: 'bot', seatId, displayName: `Bot ${number}` }
}

function seatedGuests(room: Room): Guest[] {
  return room.seats.filter((seat): seat is HumanSeat => seat.kind === 'human' && !seat.withdrawal).map((seat) => seat.guest)
}

function assertChipSupply(match: RoomMatch): void {
  const { state, settlement } = match.hand
  const tableChips = settlement
    ? [...match.nextStacks.values()].reduce((total, stack) => total + stack, 0)
    : state.players.reduce((total, { stack, committedThisHand }) => total + stack + committedThisHand, 0)
  if (tableChips + retiredChips(match) !== totalChips(match)) throw new Error('Match chip supply changed.')
}
