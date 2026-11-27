import {
  LAST_LATE_SEATING_HAND, MAX_PLAYERS, MIN_PLAYERS,
  type LateEntry, type LobbyAcknowledgement, type MatchExit, type MatchOutcome, type MatchSettings,
  type PlayingTable, type RoomEntry, type RoomVisibility, type WithdrawalReason,
} from '@cg-poker/shared'

import type { HandSettlement, HandState } from '../game-engine/index.js'

export interface Guest {
  readonly reconnectCredential: string
  readonly displayName: string
  readonly commandHistory: Map<string, { fingerprint: string; response: LobbyAcknowledgement }>
  connectionId: string | undefined
  room: Room | undefined
  expiry: NodeJS.Timeout | undefined
}

export interface HumanSeat {
  readonly kind: 'human'
  readonly seatId: number
  readonly guest: Guest
  readonly seatedAfterHand: number
  ready: boolean
  reconnectUntil: number | null
  withdrawal: WithdrawalReason | null
}

export interface BotSeat {
  readonly kind: 'bot'
  readonly seatId: number
  readonly displayName: string
}

export type Seat = HumanSeat | BotSeat

export interface RoomHand {
  readonly handId: number
  readonly turnId: number
  readonly participants: ReadonlyMap<number, { displayName: string; kind: Seat['kind'] }>
  readonly departures: Map<number, MatchExit['reason']>
  readonly state: HandState
  readonly lastAction: PlayingTable['lastAction']
  readonly settlement: HandSettlement | null
}

export interface RoomMatch {
  readonly initialChips: number
  readonly exits: MatchExit[]
  readonly lateEntries: LateEntry[]
  readonly nextStacks: Map<number, number>
  readonly seatedGuests: Set<Guest>
  readonly eliminatedGuests: Set<Guest>
  hand: RoomHand
  outcome: MatchOutcome | null
}

export interface ReplacementProposal {
  readonly proposalId: string
  readonly target: HumanSeat
  readonly proposerSeatId: number
  readonly eligible: ReadonlySet<number>
  readonly approvals: Set<number>
}

export interface SeatReservation {
  readonly kind: 'takeover' | 'late-seat'
  readonly guest: Guest
}

export interface Room {
  readonly code: string
  visibility: RoomVisibility
  maxPlayers: number
  readonly seats: Seat[]
  readonly spectators: Set<Guest>
  readonly reservations: Map<number, SeatReservation>
  replacement: ReplacementProposal | null
  match: RoomMatch | undefined
  settings: MatchSettings
  revision: number
  lobbyVersion: number
  expiry: NodeJS.Timeout | undefined
  botTurn: { hand: RoomHand; timer: NodeJS.Timeout } | undefined
}

// Seats are stored in join order, with stable IDs for their position at the table.
export function findSeat(room: Room, guest: Guest): HumanSeat | undefined {
  return room.seats.find((seat): seat is HumanSeat => seat.kind === 'human' && seat.guest === guest && seat.withdrawal === null)
}

export function findHost(room: Room): HumanSeat | undefined {
  return room.seats.find((seat): seat is HumanSeat => seat.kind === 'human' && seat.withdrawal === null)
}

export function seatDisplayName(seat: Seat): string {
  return seat.kind === 'human' ? seat.guest.displayName : seat.displayName
}

export function newHumanSeat(seatId: number, guest: Guest, seatedAfterHand = 0): HumanSeat {
  return { kind: 'human', seatId, guest, seatedAfterHand, ready: false, reconnectUntil: null, withdrawal: null }
}

export function occupiedSeatCount(room: Room): number {
  let count = room.seats.length
  for (const { kind } of room.reservations.values()) {
    if (kind === 'late-seat') count++
  }
  return count
}

export function freeSeatId(room: Room): number | undefined {
  if (occupiedSeatCount(room) >= room.maxPlayers) return undefined

  // Capacity limits the number of seats in use. Existing seat IDs stay stable when the limit changes.
  for (let seatId = 0; seatId < MAX_PLAYERS; seatId++) {
    if (!room.reservations.has(seatId) && !room.seats.some((seat) => seat.seatId === seatId)) return seatId
  }
  return undefined
}

export function findReservation(room: Room, guest: Guest) {
  return Array.from(room.reservations).find(([, reservation]) => reservation.guest === guest)
}

export function lateSeatingOpen(match: RoomMatch): boolean {
  // An exit can retire zero chips when a disconnected all-in player busts at settlement.
  return !match.outcome && match.hand.handId <= LAST_LATE_SEATING_HAND && !match.exits.some(({ retiredChips }) => retiredChips === 0)
}

export function canStart(room: Room): boolean {
  return room.match === undefined
    && room.seats.length >= MIN_PLAYERS
    && findHost(room) !== undefined
    && room.seats.every((seat) => seat.kind === 'bot' || (seat.ready && seat.guest.connectionId !== undefined))
}

export function roomStage(room: Room): RoomEntry['stage'] {
  if (!room.match) return 'waiting'
  if (room.match.outcome) return 'finished'
  return room.match.hand.settlement ? 'between-hands' : 'playing'
}

export function canDealNext(room: Room): boolean {
  return roomStage(room) === 'between-hands' && room.seats.every((seat) => seat.kind === 'bot' || seat.guest.connectionId !== undefined)
}

export function retiredChips(match: RoomMatch): number {
  return match.exits.reduce((total, exit) => total + exit.retiredChips, 0)
}

export function totalChips(match: RoomMatch): number {
  return match.lateEntries.reduce((total, entry) => total + entry.chips, match.initialChips)
}
