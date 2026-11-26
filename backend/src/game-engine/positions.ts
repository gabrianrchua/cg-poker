import { MAX_PLAYERS } from '@cg-poker/shared'

export interface HandPositions {
  // The button and small blind can mark vacant seats under the dead-button rule.
  readonly buttonSeatId: number
  readonly smallBlindSeatId: number
  readonly bigBlindSeatId: number
}

export type ButtonAssignment =
  | { readonly kind: 'first-hand'; readonly buttonSeatId: number }
  | { readonly kind: 'next-hand'; readonly previous: HandPositions }

interface Seated {
  readonly seatId: number
}

export function isSeatId(seatId: number): boolean {
  return Number.isInteger(seatId) && seatId >= 0 && seatId < MAX_PLAYERS
}

/** Rotate seats, already sorted clockwise, so the first seat follows the given position. */
export function clockwiseAfter<T extends Seated>(seats: readonly T[], seatId: number): readonly T[] {
  const pivot = seats.findIndex((seat) => seat.seatId > seatId)
  return pivot < 0 ? seats : [...seats.slice(pivot), ...seats.slice(0, pivot)]
}

export function assignPositions(seats: readonly Seated[], assignment: ButtonAssignment): HandPositions {
  if (assignment.kind === 'first-hand') {
    const { buttonSeatId } = assignment
    if (!seats.some((seat) => seat.seatId === buttonSeatId)) {
      throw new RangeError('The first button must be at a seat with chips.')
    }

    const order = clockwiseAfter(seats, buttonSeatId)
    const smallBlindSeatId = seats.length === 2 ? buttonSeatId : order[0]!.seatId
    const bigBlindSeatId = order[seats.length === 2 ? 0 : 1]!.seatId
    return { buttonSeatId, smallBlindSeatId, bigBlindSeatId }
  }

  const { previous } = assignment
  if (!isSeatId(previous.buttonSeatId) || !isSeatId(previous.smallBlindSeatId) || !isSeatId(previous.bigBlindSeatId)) {
    throw new RangeError('Previous blind and button positions must be valid seats.')
  }
  const [nextBigBlind, other] = clockwiseAfter(seats, previous.bigBlindSeatId)
  const bigBlindSeatId = nextBigBlind!.seatId

  if (seats.length === 2) {
    // The last big blind becomes the button if still seated.
    const buttonSeatId = other!.seatId
    return { buttonSeatId, smallBlindSeatId: buttonSeatId, bigBlindSeatId }
  }

  // The big blind follows the remaining players. The other markers follow the prior blinds.
  return {
    buttonSeatId: previous.smallBlindSeatId,
    smallBlindSeatId: previous.bigBlindSeatId,
    bigBlindSeatId,
  }
}
