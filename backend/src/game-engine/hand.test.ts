import { DEFAULT_MATCH_SETTINGS, MAX_PLAYERS, MAX_STARTING_STACK } from '@cg-poker/shared'
import { expect, test } from 'vitest'

import { dealHand, dealNextStreet, type DealtHand } from './hand.js'
import {
  createDeck, getTurnOrder, shuffleDeck,
  type ButtonAssignment, type Card, type SeatStack,
} from './index.js'

const deck = createDeck()

function seats(...seatIds: number[]): SeatStack[] {
  return seatIds.map((seatId) => ({ seatId, stack: 100 }))
}

function deal(players: readonly SeatStack[], button: ButtonAssignment, cards = deck): DealtHand {
  return dealHand({ seats: players, settings: DEFAULT_MATCH_SETTINGS, button, deck: cards })
}

function previous(hand: DealtHand): ButtonAssignment {
  return { kind: 'next-hand', previous: hand.positions }
}

test('creates all 52 cards and shuffles using the supplied random choices', () => {
  const key = ({ rank, suit }: Card) => `${rank}:${suit}`
  expect(deck).toHaveLength(52)
  expect(new Set(deck.map(key)).size).toBe(52)
  expect(new Set(deck.map((card) => card.rank)).size).toBe(13)
  expect(new Set(deck.map((card) => card.suit)).size).toBe(4)

  const upperBounds: number[] = []
  const shuffled = shuffleDeck((upperBound) => {
    upperBounds.push(upperBound)
    return 0
  })
  expect(upperBounds).toEqual(Array.from({ length: 51 }, (_, index) => 52 - index))
  expect(shuffled).toEqual([...deck.slice(1), deck[0]])
  expect(shuffleDeck((upperBound) => upperBound - 1)).toEqual(deck)
  expect(() => shuffleDeck((upperBound) => upperBound)).toThrow(RangeError)
  expect(() => shuffleDeck(() => 1.5)).toThrow(RangeError)
})

test('deals one card per pass clockwise from the button across sparse seats', () => {
  const players = seats(7, 2, 5, 0)
  const inputDeck = [...deck]
  const preflop = deal(players, { kind: 'first-hand', buttonSeatId: 5 }, inputDeck)

  expect(preflop.positions).toEqual({ buttonSeatId: 5, smallBlindSeatId: 7, bigBlindSeatId: 0 })
  expect(preflop.players.map(({ seatId, holeCards }) => [seatId, holeCards])).toEqual([
    [0, [deck[1], deck[5]]],
    [2, [deck[2], deck[6]]],
    [5, [deck[3], deck[7]]],
    [7, [deck[0], deck[4]]],
  ])
  expect(getTurnOrder(preflop)).toEqual([2, 5, 7, 0])
  expect(getTurnOrder(dealNextStreet(preflop))).toEqual([7, 0, 2, 5])
  expect(preflop.deck).toEqual(deck.slice(8))
  expect(preflop.deck[0]).not.toBe(inputDeck[8])
  expect(players).toEqual(seats(7, 2, 5, 0))
  expect(inputDeck).toEqual(deck)
})

test('burns once per community street and preserves chip totals through the river at a full table', () => {
  const preflop = deal(seats(0, 1, 2, 3, 4, 5, 6, 7), { kind: 'first-hand', buttonSeatId: 0 })
  const flop = dealNextStreet(preflop)
  const turn = dealNextStreet(flop)
  const river = dealNextStreet(turn)

  expect(preflop).toMatchObject({ street: 'preflop', board: [], burnedCards: [] })
  expect(flop).toMatchObject({ street: 'flop', board: deck.slice(17, 20), burnedCards: [deck[16]] })
  expect(turn).toMatchObject({ street: 'turn', board: [...flop.board, deck[21]], burnedCards: [deck[16], deck[20]] })
  expect(river).toMatchObject({ street: 'river', board: [...turn.board, deck[23]], burnedCards: [deck[16], deck[20], deck[22]] })
  expect(river.deck).toEqual(deck.slice(24))
  expect(river.players.flatMap((player) => player.holeCards)).toEqual(preflop.players.flatMap((player) => player.holeCards))
  expect(river.players.every((player) => player.committedThisStreet === 0)).toBe(true)
  expect(river.players.map((player) => player.committedThisHand)).toEqual([0, 5, 10, 0, 0, 0, 0, 0])
  expect(river.players.reduce((sum, player) => sum + player.stack + player.committedThisHand, 0)).toBe(800)
  expect(preflop.players[2]).toMatchObject({ stack: 90, committedThisStreet: 10, committedThisHand: 10 })
  expect(() => dealNextStreet(river)).toThrow('The river is the final street.')
})

test('posts short blinds all-in and keeps them eligible for the hand with no betting turn', () => {
  const hand = deal([
    { seatId: 0, stack: 100 }, { seatId: 2, stack: 3 }, { seatId: 6, stack: 4 }, { seatId: 7, stack: 100 },
  ], { kind: 'first-hand', buttonSeatId: 0 })

  expect(hand.blinds).toEqual({ smallBlind: 5, bigBlind: 10 })
  expect(hand.players[1]).toMatchObject({ seatId: 2, stack: 0, committedThisStreet: 3, committedThisHand: 3 })
  expect(hand.players[2]).toMatchObject({ seatId: 6, stack: 0, committedThisStreet: 4, committedThisHand: 4 })
  expect(hand.players[1]?.holeCards).toEqual([deck[0], deck[4]])
  expect(hand.players[2]?.holeCards).toEqual([deck[1], deck[5]])
  expect(getTurnOrder(hand)).toEqual([7, 0])
  expect(getTurnOrder(dealNextStreet(hand))).toEqual([7, 0])
})

test('advances the big blind when the old small blind busts and leaves the button at the vacant position', () => {
  const first = deal(seats(0, 2, 4, 6, 7), { kind: 'first-hand', buttonSeatId: 0 })
  const next = deal(seats(0, 4, 6, 7), previous(first))

  expect(next.positions).toEqual({ buttonSeatId: 2, smallBlindSeatId: 4, bigBlindSeatId: 6 })
  expect(getTurnOrder(next)).toEqual([7, 0, 4, 6])
  expect(getTurnOrder(dealNextStreet(next))).toEqual([4, 6, 7, 0])
  expect(next.players.find(({ seatId }) => seatId === 4)?.holeCards).toEqual([deck[0], deck[4]])
})

test('posts a single big blind when the previous big blind has busted', () => {
  const first = deal(seats(0, 2, 4, 6, 7), { kind: 'first-hand', buttonSeatId: 0 })
  const next = deal([...seats(0, 2, 6, 7), { seatId: 4, stack: 0 }], previous(first))

  expect(next.positions).toEqual({ buttonSeatId: 2, smallBlindSeatId: 4, bigBlindSeatId: 6 })
  expect(next.players.map(({ seatId, committedThisHand }) => [seatId, committedThisHand])).toEqual([
    [0, 0], [2, 0], [6, 10], [7, 0],
  ])
  expect(next.players.find(({ seatId }) => seatId === 6)?.holeCards).toEqual([deck[0], deck[4]])
})

test('carries vacant positions forward when both blinds are eliminated', () => {
  const first = deal(seats(0, 2, 4, 6, 7), { kind: 'first-hand', buttonSeatId: 0 })
  const second = deal(seats(0, 6, 7), previous(first))
  const third = deal(seats(0, 6, 7), previous(second))
  const fourth = deal(seats(0, 6, 7), previous(third))

  expect(second.positions).toEqual({ buttonSeatId: 2, smallBlindSeatId: 4, bigBlindSeatId: 6 })
  expect(third.positions).toEqual({ buttonSeatId: 4, smallBlindSeatId: 6, bigBlindSeatId: 7 })
  expect(fourth.positions).toEqual({ buttonSeatId: 6, smallBlindSeatId: 7, bigBlindSeatId: 0 })
})

test('starts heads-up with the button posting small, receiving cards last and acting first preflop', () => {
  const headsUp = deal(seats(6, 2), { kind: 'first-hand', buttonSeatId: 6 })

  expect(headsUp.positions).toEqual({ buttonSeatId: 6, smallBlindSeatId: 6, bigBlindSeatId: 2 })
  expect(headsUp.players).toMatchObject([
    { seatId: 2, holeCards: [deck[0], deck[2]], committedThisHand: 10 },
    { seatId: 6, holeCards: [deck[1], deck[3]], committedThisHand: 5 },
  ])
  expect(getTurnOrder(headsUp)).toEqual([6, 2])
  expect(getTurnOrder(dealNextStreet(headsUp))).toEqual([2, 6])
})

test('moves the big blind clockwise when reducing to heads-up and alternates thereafter', () => {
  const first = deal(seats(1, 3, 6), { kind: 'first-hand', buttonSeatId: 6 })
  expect(first.positions.bigBlindSeatId).toBe(3)

  const headsUp = deal(seats(3, 6), previous(first))
  expect(headsUp.positions).toEqual({ buttonSeatId: 3, smallBlindSeatId: 3, bigBlindSeatId: 6 })
  expect(deal(seats(3, 6), previous(headsUp)).positions).toEqual({ buttonSeatId: 6, smallBlindSeatId: 6, bigBlindSeatId: 3 })
  expect(deal(seats(1, 6), previous(first)).positions).toEqual({ buttonSeatId: 1, smallBlindSeatId: 1, bigBlindSeatId: 6 })
})

test('rejects invalid decks, seats and chip amounts before starting a hand', () => {
  const button = { kind: 'first-hand', buttonSeatId: 0 } as const
  expect(() => deal(seats(0, 1), button, deck.slice(1))).toThrow('52 cards')
  expect(() => deal(seats(0, 1), button, [...deck.slice(1), deck[1]!])).toThrow('duplicate card')
  expect(() => deal(seats(0, 0), button)).toThrow('unique valid ID')
  expect(() => deal(seats(0, MAX_PLAYERS), button)).toThrow('unique valid ID')
  expect(() => deal(seats(1, 2), button)).toThrow('first button')
  expect(() => deal([...seats(0), { seatId: 1, stack: 0 }], button)).toThrow('At least two seats')
  expect(() => deal([...seats(0), { seatId: 1, stack: -1 }], button)).toThrow('non-negative chips')
  expect(() => deal([...seats(0), { seatId: 1, stack: MAX_PLAYERS * MAX_STARTING_STACK }], button)).toThrow('chip supply')
})
