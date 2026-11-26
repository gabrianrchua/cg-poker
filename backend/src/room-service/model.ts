import { MIN_PLAYERS, type LobbyAcknowledgement, type MatchSettings, type PlayingTable, type RoomEntry } from '@cg-poker/shared'

import type { HandSettlement, HandState } from '../game-engine/index.js'

export interface Guest {
  readonly reconnectCredential: string
  readonly displayName: string
  readonly commandHistory: Map<string, { fingerprint: string; response: LobbyAcknowledgement }>
  connectionId: string | undefined
  room: Room | undefined
  expiry: NodeJS.Timeout | undefined
}

export interface Seat {
  readonly seatId: number
  readonly guest: Guest
  ready: boolean
}

export interface RoomHand {
  readonly handId: number
  readonly turnId: number
  readonly names: ReadonlyMap<number, string>
  readonly state: HandState
  readonly lastAction: PlayingTable['lastAction']
  readonly settlement: HandSettlement | null
}

export interface Room {
  readonly code: string
  readonly seats: Seat[]
  readonly spectators: Set<Guest>
  hand: RoomHand | undefined
  settings: MatchSettings
  revision: number
  lobbyVersion: number
  expiry: NodeJS.Timeout | undefined
}

// Seats are stored in join order, with stable IDs for their position at the table.
export function findSeat(room: Room, guest: Guest): Seat | undefined {
  return room.seats.find((seat) => seat.guest === guest)
}

export function canStart(room: Room, guest: Guest): boolean {
  return room.hand === undefined
    && room.seats[0]?.guest === guest
    && room.seats.length >= MIN_PLAYERS
    && room.seats.every((seat) => seat.ready && seat.guest.connectionId !== undefined)
}

export function roomStage(room: Room): RoomEntry['stage'] {
  if (!room.hand) return 'waiting'
  return room.hand.settlement ? 'between-hands' : 'playing'
}
