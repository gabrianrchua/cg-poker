import { CARD_RANKS, CARD_SUITS, type Card } from '@cg-poker/shared'

export type { Card } from '@cg-poker/shared'

const deckSize = CARD_RANKS.length * CARD_SUITS.length

export function createDeck(): readonly Card[] {
  return CARD_SUITS.flatMap((suit) => CARD_RANKS.map((rank) => ({ rank, suit })))
}

/** The caller supplies a uniform integer in [0, upperBound), such as Node's randomInt. */
export function shuffleDeck(randomIndex: (upperBound: number) => number): readonly Card[] {
  const deck = [...createDeck()]
  for (let upperBound = deck.length; upperBound > 1; upperBound--) {
    const index = randomIndex(upperBound)
    if (!Number.isInteger(index) || index < 0 || index >= upperBound) {
      throw new RangeError(`Shuffle must return an integer from 0 through ${upperBound - 1}.`)
    }

    const last = upperBound - 1
    const lastCard = deck[last]!
    deck[last] = deck[index]!
    deck[index] = lastCard
  }
  return deck
}

export function copyDeck(deck: readonly Card[]): readonly Card[] {
  if (deck.length !== deckSize) throw new RangeError('A Hold’em deck must contain 52 cards.')

  const seen = new Set<string>()
  return Array.from(deck, (card) => {
    if (!card || !CARD_RANKS.includes(card.rank) || !CARD_SUITS.includes(card.suit)) {
      throw new RangeError('The deck contains an invalid card.')
    }
    const { rank, suit } = card
    const face = `${rank}:${suit}`
    if (seen.has(face)) throw new RangeError('The deck contains a duplicate card.')
    seen.add(face)
    return { rank, suit }
  })
}
