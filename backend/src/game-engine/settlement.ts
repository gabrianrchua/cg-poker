import type { HandState } from './betting.js'
import type { HandPlayer, SeatStack } from './hand.js'
import { clockwiseAfter } from './positions.js'
import { compareHandRanks, rankBestHand, type HandRank } from './ranking.js'

export interface ChipAward {
  readonly seatId: number
  readonly chips: number
}

export interface PotResult {
  readonly chips: number
  readonly eligibleSeatIds: readonly number[]
  readonly awards: readonly ChipAward[]
}

interface RankedSeat {
  readonly seatId: number
  readonly rank: HandRank
}

type Contribution = Pick<HandPlayer, 'seatId' | 'committedThisHand'>

type HandOutcome =
  | { readonly kind: 'uncontested'; readonly winnerSeatId: number }
  | { readonly kind: 'showdown'; readonly ranks: readonly RankedSeat[] }

export type HandSettlement = HandOutcome & {
  readonly refund: ChipAward | null
  // The main pot comes first, followed by any side pots in contribution order.
  readonly pots: readonly PotResult[]
  readonly stacks: readonly SeatStack[]
}

/** Calculate payouts from a finished hand while keeping its betting record intact. */
export function settleHand(hand: HandState): HandSettlement {
  const { phase, players } = hand
  if (phase.kind === 'betting') throw new Error('Finish betting before settling a hand.')

  const refund = uncalledBet(players)
  const contributions = players.map(({ seatId, committedThisHand }) => ({
    seatId, committedThisHand: committedThisHand - (refund?.seatId === seatId ? refund.chips : 0),
  }))

  let outcome: HandOutcome
  let pots: readonly PotResult[]
  if (phase.kind === 'uncontested') {
    const { winnerSeatId } = phase
    const chips = contributions.reduce((total, seat) => total + seat.committedThisHand, 0)
    pots = chips === 0 ? [] : [awardPot(chips, [winnerSeatId], [winnerSeatId])]
    outcome = { kind: 'uncontested', winnerSeatId }
  } else {
    // Keep showdown seats in split-pot order, including when the button is vacant.
    const live = clockwiseAfter(players.filter(({ folded }) => !folded), hand.positions.buttonSeatId)
    const ranks = live.map(({ seatId, holeCards }) => ({ seatId, rank: rankBestHand([...hand.board, ...holeCards]) }))
    pots = showdownPots(contributions, ranks)
    outcome = { kind: 'showdown', ranks }
  }

  const stacks = players.map(({ seatId, stack }) => {
    const returned = refund?.seatId === seatId ? refund.chips : 0
    const winnings = pots.reduce((total, pot) => total + (pot.awards.find((award) => award.seatId === seatId)?.chips ?? 0), 0)
    return { seatId, stack: stack + returned + winnings }
  })
  return { ...outcome, pots, refund, stacks }
}

function uncalledBet(players: readonly HandPlayer[]): ChipAward | null {
  const ordered = [...players].sort((left, right) => right.committedThisHand - left.committedThisHand)
  const { seatId, folded, committedThisHand } = ordered[0]!
  const excess = committedThisHand - ordered[1]!.committedThisHand
  return excess > 0 && !folded ? { seatId, chips: excess } : null
}

function showdownPots(contributions: readonly Contribution[], ranks: readonly RankedSeat[]): readonly PotResult[] {
  const bySeat = new Map(contributions.map(({ seatId, committedThisHand }) => [seatId, committedThisHand]))
  // A new pot starts only where the set of live contenders changes.
  const caps = [...new Set(ranks.map(({ seatId }) => bySeat.get(seatId)!))]
    .filter((cap) => cap > 0)
    .sort((left, right) => left - right)

  const highestCap = caps.at(-1) ?? 0
  if (contributions.some(({ committedThisHand }) => committedThisHand > highestCap)) {
    throw new Error('Showdown contributions exceed the highest live contribution.')
  }

  return caps.map((cap, index) => {
    const lowerCap = caps[index - 1] ?? 0
    const chips = contributions.reduce((total, { committedThisHand }) =>
      total + Math.min(committedThisHand, cap) - Math.min(committedThisHand, lowerCap), 0)
    const eligible = ranks.filter(({ seatId }) => bySeat.get(seatId)! >= cap)
    const best = eligible.reduce((winner, seat) => compareHandRanks(seat.rank, winner.rank) > 0 ? seat : winner)
    const winners = eligible.filter(({ rank }) => compareHandRanks(rank, best.rank) === 0)
    return awardPot(chips, eligible.map(({ seatId }) => seatId), winners.map(({ seatId }) => seatId))
  })
}

function awardPot(chips: number, eligibleSeatIds: readonly number[], winners: readonly number[]): PotResult {
  const share = Math.floor(chips / winners.length)
  const remainder = chips % winners.length
  const awards = winners.map((seatId, index) => ({ seatId, chips: share + (index < remainder ? 1 : 0) }))
  return { chips, eligibleSeatIds, awards }
}
