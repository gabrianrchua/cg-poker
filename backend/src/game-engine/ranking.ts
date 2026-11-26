import type { Card } from './cards.js'

const categories = [
  'high-card', 'one-pair', 'two-pair', 'three-of-a-kind', 'straight', 'flush',
  'full-house', 'four-of-a-kind', 'straight-flush',
] as const

export interface HandRank {
  readonly category: typeof categories[number]
  // The first differing rank decides a tie within a category. Suits have no rank.
  readonly tiebreakers: readonly number[]
}

/** Compare from left to right, returning a positive value when left wins. */
export function compareHandRanks(left: HandRank, right: HandRank): number {
  const categoryDifference = categories.indexOf(left.category) - categories.indexOf(right.category)
  if (categoryDifference !== 0) return categoryDifference

  for (const [index, rank] of left.tiebreakers.entries()) {
    const difference = rank - right.tiebreakers[index]!
    if (difference !== 0) return difference
  }
  return 0
}

/** Rank the best five-card hand available from cards in a validated deck. */
export function rankBestHand(cards: readonly Card[]): HandRank {
  if (cards.length < 5 || cards.length > 7) throw new RangeError('Ranking requires five to seven cards.')

  let best: HandRank | undefined
  for (const five of fiveCardHands(cards, [], 0)) {
    const rank = rankFive(five)
    if (!best || compareHandRanks(rank, best) > 0) best = rank
  }
  return best!
}

function* fiveCardHands(cards: readonly Card[], chosen: readonly Card[], from: number): Generator<readonly Card[]> {
  const needed = 5 - chosen.length
  if (needed === 0) {
    yield chosen
    return
  }
  for (let index = from; index <= cards.length - needed; index++) {
    yield* fiveCardHands(cards, [...chosen, cards[index]!], index + 1)
  }
}

function rankFive(cards: readonly Card[]): HandRank {
  const counts = new Map<number, number>()
  for (const { rank } of cards) counts.set(rank, (counts.get(rank) ?? 0) + 1)

  // Put larger groups first, then order groups of equal size by rank.
  const groups = [...counts].sort(([leftRank, leftCount], [rightRank, rightCount]) =>
    rightCount - leftCount || rightRank - leftRank)
  const [firstRank, firstCount] = groups[0]!
  const [secondRank, secondCount] = groups[1]!
  const ranks = groups.map(([rank]) => rank)
  const flush = cards.every(({ suit }) => suit === cards[0]!.suit)
  const straight = straightHighCard(ranks)

  if (flush && straight !== undefined) return { category: 'straight-flush', tiebreakers: [straight] }
  if (firstCount === 4) return { category: 'four-of-a-kind', tiebreakers: [firstRank, secondRank] }
  if (firstCount === 3 && secondCount === 2) return { category: 'full-house', tiebreakers: [firstRank, secondRank] }
  if (flush) return { category: 'flush', tiebreakers: ranks }
  if (straight !== undefined) return { category: 'straight', tiebreakers: [straight] }
  if (firstCount === 3) return { category: 'three-of-a-kind', tiebreakers: ranks }
  if (secondCount === 2) return { category: 'two-pair', tiebreakers: ranks }
  if (firstCount === 2) return { category: 'one-pair', tiebreakers: ranks }
  return { category: 'high-card', tiebreakers: ranks }
}

function straightHighCard(ranks: readonly number[]): number | undefined {
  if (ranks.length !== 5) return undefined
  const [high, second, , , low] = ranks
  if (high! - low! === 4) return high
  if (high === 14 && second === 5 && low === 2) return 5
  return undefined
}
