import type { Card, HAND_CATEGORIES } from '@cg-poker/shared'

type HandRankGuide = {
  name: string
  description: string
  example: readonly [Card, Card, Card, Card, Card]
  highlighted: 1 | 2 | 3 | 4 | 5
}

export const handRanks = {
  'high-card': {
    name: 'High card', description: 'The highest cards when no other hand applies.', highlighted: 1,
    example: [
      { rank: 14, suit: 'spades' }, { rank: 11, suit: 'diamonds' }, { rank: 8, suit: 'clubs' },
      { rank: 5, suit: 'hearts' }, { rank: 2, suit: 'diamonds' },
    ],
  },
  'one-pair': {
    name: 'One pair', description: 'Two cards of the same rank.', highlighted: 2,
    example: [
      { rank: 9, suit: 'clubs' }, { rank: 9, suit: 'diamonds' }, { rank: 14, suit: 'spades' },
      { rank: 6, suit: 'hearts' }, { rank: 2, suit: 'clubs' },
    ],
  },
  'two-pair': {
    name: 'Two pair', description: 'Two cards of one rank and two of another.', highlighted: 4,
    example: [
      { rank: 13, suit: 'spades' }, { rank: 13, suit: 'hearts' }, { rank: 5, suit: 'clubs' },
      { rank: 5, suit: 'diamonds' }, { rank: 8, suit: 'spades' },
    ],
  },
  'three-of-a-kind': {
    name: 'Three of a kind', description: 'Three cards of the same rank.', highlighted: 3,
    example: [
      { rank: 12, suit: 'clubs' }, { rank: 12, suit: 'diamonds' }, { rank: 12, suit: 'hearts' },
      { rank: 8, suit: 'spades' }, { rank: 3, suit: 'clubs' },
    ],
  },
  straight: {
    name: 'Straight', description: 'Five consecutive ranks. An ace can be high or low.', highlighted: 5,
    example: [
      { rank: 9, suit: 'spades' }, { rank: 8, suit: 'diamonds' }, { rank: 7, suit: 'clubs' },
      { rank: 6, suit: 'hearts' }, { rank: 5, suit: 'spades' },
    ],
  },
  flush: {
    name: 'Flush', description: 'Five cards of the same suit.', highlighted: 5,
    example: [
      { rank: 14, suit: 'hearts' }, { rank: 11, suit: 'hearts' }, { rank: 8, suit: 'hearts' },
      { rank: 5, suit: 'hearts' }, { rank: 2, suit: 'hearts' },
    ],
  },
  'full-house': {
    name: 'Full house', description: 'Three cards of one rank and two of another.', highlighted: 5,
    example: [
      { rank: 11, suit: 'clubs' }, { rank: 11, suit: 'diamonds' }, { rank: 11, suit: 'spades' },
      { rank: 4, suit: 'clubs' }, { rank: 4, suit: 'hearts' },
    ],
  },
  'four-of-a-kind': {
    name: 'Four of a kind', description: 'Four cards of the same rank.', highlighted: 4,
    example: [
      { rank: 7, suit: 'clubs' }, { rank: 7, suit: 'diamonds' }, { rank: 7, suit: 'hearts' },
      { rank: 7, suit: 'spades' }, { rank: 13, suit: 'clubs' },
    ],
  },
  'straight-flush': {
    name: 'Straight flush', description: 'Five consecutive cards of the same suit. An ace-high straight flush is a royal flush.',
    highlighted: 5,
    example: [
      { rank: 14, suit: 'spades' }, { rank: 13, suit: 'spades' }, { rank: 12, suit: 'spades' },
      { rank: 11, suit: 'spades' }, { rank: 10, suit: 'spades' },
    ],
  },
} satisfies Record<(typeof HAND_CATEGORIES)[number], HandRankGuide>
