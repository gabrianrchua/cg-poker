import {
  MIN_PLAYERS, type LobbyAcknowledgement, type MatchExit, type MatchOutcome, type MatchSettings,
  type PlayingTable, type RoomEntry, type WithdrawalReason,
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
  readonly state: HandState
  readonly lastAction: PlayingTable['lastAction']
  readonly settlement: HandSettlement | null
}

export interface RoomMatch {
  readonly totalChips: number
  readonly exits: MatchExit[]
  hand: RoomHand
  outcome: MatchOutcome | null
}

export interface Room {
  readonly code: string
  readonly seats: Seat[]
  readonly spectators: Set<Guest>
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

export function canStart(room: Room, guest: Guest): boolean {
  return room.match === undefined
    && findHost(room)?.guest === guest
    && room.seats.length >= MIN_PLAYERS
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
