import { MAX_PLAYERS, MAX_STARTING_STACK, MIN_PLAYERS, MatchSettingsSchema, type MatchSettings, type Street } from '@cg-poker/shared'

import { copyDeck, type Card } from './cards.js'
import { assignPositions, clockwiseAfter, isSeatId, type ButtonAssignment, type HandPositions } from './positions.js'

export interface SeatStack {
  readonly seatId: number
  readonly stack: number
}

export interface HandPlayer extends SeatStack {
  readonly holeCards: readonly [Card, Card]
  readonly folded: boolean
  readonly committedThisStreet: number
  readonly committedThisHand: number
}

export type { Street } from '@cg-poker/shared'

// The deck, burns, and hole cards belong to the server's internal hand state.
export interface DealtHand {
  readonly positions: HandPositions
  readonly blinds: Readonly<Pick<MatchSettings, 'smallBlind' | 'bigBlind'>>
  readonly players: readonly HandPlayer[]
  readonly street: Street
  readonly board: readonly Card[]
  readonly burnedCards: readonly Card[]
  readonly deck: readonly Card[]
}

export interface StartHandInput {
  readonly seats: readonly SeatStack[]
  readonly settings: Readonly<MatchSettings>
  readonly button: ButtonAssignment
  readonly deck: readonly Card[]
}

function seatsWithChips(seats: readonly SeatStack[]): readonly SeatStack[] {
  const occupied = new Set<number>()
  let totalChips = 0
  for (const { seatId, stack } of seats) {
    if (!isSeatId(seatId) || occupied.has(seatId)) throw new RangeError('Each seat must have a unique valid ID.')
    if (!Number.isSafeInteger(stack) || stack < 0) throw new RangeError('Stacks must contain whole, non-negative chips.')
    occupied.add(seatId)
    totalChips += stack
  }
  if (totalChips > MAX_PLAYERS * MAX_STARTING_STACK) throw new RangeError('Stacks exceed the maximum chip supply.')

  const active = seats.filter((seat) => seat.stack > 0).sort((left, right) => left.seatId - right.seatId)
  if (active.length < MIN_PLAYERS) throw new RangeError('At least two seats need chips to deal a hand.')
  return active
}

/** Deal from the top of the supplied deck, with its first card at index zero. */
export function dealHand(input: StartHandInput): DealtHand {
  const seats = seatsWithChips(input.seats)
  const { smallBlind, bigBlind } = MatchSettingsSchema.parse(input.settings)
  const positions = assignPositions(seats, input.button)
  const deck = copyDeck(input.deck)
  const dealOrder = clockwiseAfter(seats, positions.buttonSeatId)

  const players = dealOrder.map(({ seatId, stack }, index): HandPlayer => {
    let amountDue = 0
    if (seatId === positions.bigBlindSeatId) amountDue = bigBlind
    else if (seatId === positions.smallBlindSeatId) amountDue = smallBlind
    const posted = Math.min(stack, amountDue)

    return {
      seatId,
      stack: stack - posted,
      holeCards: [deck[index]!, deck[index + seats.length]!],
      folded: false,
      committedThisStreet: posted,
      committedThisHand: posted,
    }
  }).sort((left, right) => left.seatId - right.seatId)

  return {
    positions,
    blinds: { smallBlind, bigBlind },
    players,
    street: 'preflop',
    board: [],
    burnedCards: [],
    deck: deck.slice(seats.length * 2),
  }
}

function openingSeat(hand: DealtHand): number {
  return hand.street === 'preflop' ? hand.positions.bigBlindSeatId : hand.positions.buttonSeatId
}

/** List the live players with chips clockwise from the given seat or the street's opening position. */
export function getTurnOrder(hand: DealtHand, afterSeatId = openingSeat(hand)): readonly number[] {
  const eligible = hand.players.filter((player) => !player.folded && player.stack > 0)
  return clockwiseAfter(eligible, afterSeatId).map((player) => player.seatId)
}

const nextDeal = {
  preflop: { street: 'flop', count: 3 },
  flop: { street: 'turn', count: 1 },
  turn: { street: 'river', count: 1 },
} as const

/** The betting engine calls this once the current round is closed. */
export function dealNextStreet(hand: DealtHand): DealtHand {
  if (hand.street === 'river') throw new RangeError('The river is the final street.')

  const { street, count } = nextDeal[hand.street]
  return {
    ...hand,
    street,
    board: [...hand.board, ...hand.deck.slice(1, count + 1)],
    burnedCards: [...hand.burnedCards, hand.deck[0]!],
    deck: hand.deck.slice(count + 1),
    players: hand.players.map((player) => ({ ...player, committedThisStreet: 0 })),
  }
}
