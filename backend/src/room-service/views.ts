import type { RoomEntry, RoomSnapshot } from '@cg-poker/shared'

import { canStart, findSeat, type Guest, type Room } from './model.js'

export function projectRoomEntry(room: Room): RoomEntry {
  return { code: room.code, stage: room.stage, playerCount: room.seats.length }
}

export function projectRoom(room: Room, guest: Guest): RoomSnapshot {
  const seat = findSeat(room, guest)
  const host = room.seats[0]?.guest

  return {
    code: room.code,
    stage: room.stage,
    revision: room.revision,
    lobbyVersion: room.lobbyVersion,
    settings: { ...room.settings },
    seats: room.seats.map(({ seatId, guest, ready }) => ({
      seatId,
      displayName: guest.displayName,
      host: guest === host,
      connected: guest.connectionId !== undefined,
      ready,
    })).sort((left, right) => left.seatId - right.seatId),
    spectatorCount: Array.from(room.spectators).filter((spectator) => spectator.connectionId !== undefined).length,
    self: seat
      ? { role: 'player', seatId: seat.seatId, canStart: canStart(room, guest) }
      : { role: 'spectator' },
  }
}
