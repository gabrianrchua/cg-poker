import { MIN_PLAYERS, type LobbyAcknowledgement, type MatchSettings } from '@cg-poker/shared'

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

export interface Room {
  readonly code: string
  readonly seats: Seat[]
  readonly spectators: Set<Guest>
  stage: 'waiting' | 'locked'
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
  return room.stage === 'waiting'
    && room.seats[0]?.guest === guest
    && room.seats.length >= MIN_PLAYERS
    && room.seats.every((seat) => seat.ready && seat.guest.connectionId !== undefined)
}
