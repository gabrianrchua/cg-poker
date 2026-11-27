import type { Card } from '@cg-poker/shared'
import { expect, test } from 'vitest'

import { chooseBotAction } from './strategy.js'

const royalFlush = ([10, 11, 12, 13, 14] as const).map((rank): Card => ({ rank, suit: 'hearts' }))
const broadway: readonly Card[] = [
  { rank: 10, suit: 'hearts' },
  { rank: 11, suit: 'hearts' },
  { rank: 12, suit: 'spades' },
  { rank: 13, suit: 'clubs' },
  { rank: 14, suit: 'diamonds' },
]
const facingBet = {
  holeCards: [{ rank: 2, suit: 'clubs' }, { rank: 3, suit: 'diamonds' }],
  legalActions: [
    { kind: 'fold' },
    { kind: 'call', chips: 60 },
    { kind: 'raise', minTo: 120, maxTo: 200 },
    { kind: 'all-in', to: 200 },
  ],
  stack: 200,
  committedThisStreet: 0,
  pot: 100,
  bigBlind: 10,
} as const

test.each([
  { name: 'a royal flush', board: royalFlush },
  { name: 'an unbeatable ace-high straight', board: broadway },
])('calls with $name on the river board', ({ board }) => {
  expect(chooseBotAction({ ...facingBet, board })).toEqual({ kind: 'call' })
})

test.each([
  { name: 'one hole card', board: [{ rank: 9, suit: 'hearts' } as const, ...royalFlush.slice(0, 4)] },
  { name: 'two hole cards', board: broadway.map((card): Card => card.rank === 12 ? { ...card, suit: 'hearts' } : card) },
])('can fold when an opponent can beat the river board with $name', ({ board }) => {
  expect(chooseBotAction({ ...facingBet, board })).toEqual({ kind: 'fold' })
})
