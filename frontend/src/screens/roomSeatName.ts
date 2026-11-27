interface NamedSeat {
  readonly seatId: number
  readonly displayName: string
}

export function roomSeatName(room: {
  readonly seats: readonly NamedSeat[]
  readonly table?: { readonly players: readonly NamedSeat[] }
}, seat: NamedSeat): string {
  const sharesName = (other: NamedSeat) => other.seatId !== seat.seatId && other.displayName === seat.displayName
  if (room.seats.some(sharesName) || room.table?.players.some(sharesName)) {
    return `${seat.displayName} (Seat ${seat.seatId + 1})`
  }
  return seat.displayName
}
