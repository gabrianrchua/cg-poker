import { DEFAULT_MATCH_SETTINGS } from '@cg-poker/shared'
import { expect, test } from 'vitest'

import {
  applyBettingAction, createDeck, getLegalActions, startHand, type BettingAction, type HandState,
} from './index.js'

const deck = createDeck()

function start(...stacks: number[]): HandState {
  return startHand({
    seats: stacks.map((stack, seatId) => ({ seatId, stack })),
    settings: DEFAULT_MATCH_SETTINGS,
    button: { kind: 'first-hand', buttonSeatId: 0 },
    deck,
  })
}

function act(hand: HandState, seatId: number, action: BettingAction): HandState {
  expect(hand.phase).toMatchObject({ kind: 'betting', actingSeatId: seatId })
  const result = applyBettingAction(hand, seatId, action)
  if (!result.accepted) throw new Error(`${action.kind} from seat ${seatId} was rejected: ${result.reason}`)
  expect(chipsInHand(result.state)).toBe(chipsInHand(hand))
  return result.state
}

function chipsInHand(hand: HandState): number {
  return hand.players.reduce((chips, player) => chips + player.stack + player.committedThisHand, 0)
}

test('gives the big blind its preflop option and advances after each round of action', () => {
  let hand = start(100, 100, 100)
  hand = act(hand, 0, { kind: 'call' })
  expect(getLegalActions(hand, 1)).toContainEqual({ kind: 'call', chips: 5 })
  hand = act(hand, 1, { kind: 'call' })

  expect(hand.street).toBe('preflop')
  expect(getLegalActions(hand, 2)).toEqual([
    { kind: 'fold' }, { kind: 'check' }, { kind: 'raise', minTo: 20, maxTo: 100 }, { kind: 'all-in', to: 100 },
  ])
  hand = act(hand, 2, { kind: 'raise', to: 25 })
  expect(getLegalActions(hand, 0)).toContainEqual({ kind: 'raise', minTo: 40, maxTo: 100 })
  hand = act(hand, 0, { kind: 'call' })
  hand = act(hand, 1, { kind: 'call' })

  expect(hand).toMatchObject({ street: 'flop', board: deck.slice(7, 10) })
  expect(hand.players.map((player) => player.committedThisStreet)).toEqual([0, 0, 0])
  expect(hand.players.map((player) => player.committedThisHand)).toEqual([25, 25, 25])
  expect(getLegalActions(hand, 1)).toContainEqual({ kind: 'bet', minTo: 10, maxTo: 75 })
  for (const next of ['turn', 'river', 'river']) {
    for (const seatId of [1, 2, 0]) hand = act(hand, seatId, { kind: 'check' })
    expect(hand.street).toBe(next)
  }
  expect(hand.phase).toEqual({ kind: 'showdown' })
  expect(hand.board).toEqual([deck[7], deck[8], deck[9], deck[11], deck[13]])
  expect(getLegalActions(hand, 1)).toEqual([])
  expect(applyBettingAction(hand, 1, { kind: 'check' })).toEqual({ accepted: false, reason: 'hand-ended', state: hand })
})

test('rejects out-of-turn actions, checks facing a bet and invalid wager amounts without changing the state', () => {
  const hand = start(100, 100, 100)
  const before = structuredClone(hand)
  expect(getLegalActions(hand, 1)).toEqual([])
  const outOfTurn = applyBettingAction(hand, 1, { kind: 'fold' })
  expect(outOfTurn).toMatchObject({ accepted: false, reason: 'out-of-turn' })
  expect(outOfTurn.state).toBe(hand)

  const illegal: BettingAction[] = [
    { kind: 'check' },
    { kind: 'bet', to: 25 },
    ...[10, 19, 20.5, 101, Infinity, NaN].map((to): BettingAction => ({ kind: 'raise', to })),
  ]
  for (const action of illegal) {
    const result = applyBettingAction(hand, 0, action)
    expect(result).toMatchObject({ accepted: false, reason: 'illegal-action' })
    expect(result.state).toBe(hand)
  }
  expect(hand).toEqual(before)
})

test('reopens a heads-up check after a full postflop bet and uses that bet as the raise increment', () => {
  let hand = start(100, 100)
  hand = act(hand, 0, { kind: 'call' })
  hand = act(hand, 1, { kind: 'check' })
  hand = act(hand, 1, { kind: 'check' })
  hand = act(hand, 0, { kind: 'bet', to: 24 })

  expect(getLegalActions(hand, 1)).toContainEqual({ kind: 'raise', minTo: 48, maxTo: 90 })
  const invalid = applyBettingAction(hand, 1, { kind: 'raise', to: 47 })
  expect(invalid).toMatchObject({ accepted: false, reason: 'illegal-action' })
  expect(invalid.state).toBe(hand)
  hand = act(hand, 1, { kind: 'raise', to: 52 })
  expect(getLegalActions(hand, 0)).toContainEqual({ kind: 'raise', minTo: 80, maxTo: 90 })
  hand = act(hand, 0, { kind: 'call' })
  expect(hand).toMatchObject({ street: 'turn', phase: { actingSeatId: 1, wagerTo: 0, minimumRaise: 10 } })
})

test('carries short raises without shrinking the last full raise or reopening action', () => {
  let hand = start(100, 100, 100, 100, 35, 100)
  hand = act(hand, 3, { kind: 'raise', to: 30 })
  expect(getLegalActions(hand, 4)).toEqual([{ kind: 'fold' }, { kind: 'call', chips: 30 }, { kind: 'all-in', to: 35 }])
  hand = act(hand, 4, { kind: 'all-in' })

  expect(getLegalActions(hand, 5)).toContainEqual({ kind: 'raise', minTo: 55, maxTo: 100 })
  for (const seatId of [5, 0, 1, 2]) hand = act(hand, seatId, { kind: 'call' })
  expect(getLegalActions(hand, 3)).toEqual([{ kind: 'fold' }, { kind: 'call', chips: 5 }])
  expect(applyBettingAction(hand, 3, { kind: 'all-in' })).toMatchObject({ accepted: false, reason: 'illegal-action' })
  hand = act(hand, 3, { kind: 'call' })
  expect(hand).toMatchObject({ street: 'flop', phase: { kind: 'betting', actingSeatId: 1, minimumRaise: 10 } })
})

test('reopens cumulative short all-ins only for players facing a full raise since their own last action', () => {
  let hand = start(100, 100, 100, 100, 14, 100, 20, 100)
  hand = act(hand, 3, { kind: 'call' })
  hand = act(hand, 4, { kind: 'all-in' })
  hand = act(hand, 5, { kind: 'call' })
  hand = act(hand, 6, { kind: 'all-in' })
  for (const seatId of [7, 0, 1, 2]) hand = act(hand, seatId, { kind: 'fold' })

  expect(getLegalActions(hand, 3)).toContainEqual({ kind: 'raise', minTo: 30, maxTo: 100 })
  const raised = act(hand, 3, { kind: 'raise', to: 30 })
  expect(getLegalActions(raised, 5)).toContainEqual({ kind: 'raise', minTo: 40, maxTo: 100 })

  hand = act(hand, 3, { kind: 'call' })
  expect(getLegalActions(hand, 5)).toEqual([{ kind: 'fold' }, { kind: 'call', chips: 6 }])
  hand = act(hand, 5, { kind: 'call' })
  expect(hand).toMatchObject({ street: 'flop', phase: { actingSeatId: 3 } })
})

test('opens with the big blind minimum postflop and keeps a checker closed after a short opening shove', () => {
  let hand = start(100, 100, 14, 100)
  for (const seatId of [3, 0, 1]) hand = act(hand, seatId, { kind: 'call' })
  hand = act(hand, 2, { kind: 'check' })
  hand = act(hand, 1, { kind: 'check' })
  expect(getLegalActions(hand, 2)).toEqual([{ kind: 'fold' }, { kind: 'check' }, { kind: 'all-in', to: 4 }])
  hand = act(hand, 2, { kind: 'all-in' })
  expect(getLegalActions(hand, 3)).toContainEqual({ kind: 'raise', minTo: 14, maxTo: 90 })
  hand = act(hand, 3, { kind: 'call' })
  hand = act(hand, 0, { kind: 'call' })
  expect(getLegalActions(hand, 1)).toEqual([{ kind: 'fold' }, { kind: 'call', chips: 4 }])
  hand = act(hand, 1, { kind: 'call' })
  expect(hand).toMatchObject({ street: 'turn', phase: { actingSeatId: 1 } })
})

test('uses a full preflop bring-in when two players have chips and the big blind is short', () => {
  let hand = start(100, 100, 3)
  expect(getLegalActions(hand, 0)).toContainEqual({ kind: 'call', chips: 10 })
  expect(getLegalActions(hand, 0)).toContainEqual({ kind: 'raise', minTo: 20, maxTo: 100 })

  const folded = act(hand, 0, { kind: 'fold' })
  expect(folded).toMatchObject({ street: 'river', phase: { kind: 'showdown' } })
  expect(folded.players.map((player) => player.committedThisHand)).toEqual([0, 5, 3])

  hand = act(hand, 0, { kind: 'call' })
  expect(getLegalActions(hand, 1)).toContainEqual({ kind: 'call', chips: 5 })
  hand = act(hand, 1, { kind: 'call' })
  expect(hand).toMatchObject({ street: 'flop', phase: { actingSeatId: 1 } })
})

test('offers a sole funded player only the live blind to call and then runs out the board', () => {
  let hand = start(100, 7)
  expect(getLegalActions(hand, 0)).toEqual([{ kind: 'fold' }, { kind: 'call', chips: 2 }])
  hand = act(hand, 0, { kind: 'call' })

  expect(hand).toMatchObject({ street: 'river', phase: { kind: 'showdown' } })
  expect(hand.players.map((player) => player.committedThisHand)).toEqual([7, 7])
  expect(hand.board).toEqual([deck[5], deck[6], deck[7], deck[9], deck[11]])
  expect(hand.burnedCards).toEqual([deck[4], deck[8], deck[10]])

  const forcedRunout = start(3, 4)
  expect(forcedRunout).toMatchObject({ street: 'river', phase: { kind: 'showdown' }, board: hand.board })
  expect(chipsInHand(forcedRunout)).toBe(7)
})

test('continues side betting with two funded players and lets a short player call with their remaining stack', () => {
  let hand = start(20, 140, 65)
  hand = act(hand, 0, { kind: 'all-in' })
  hand = act(hand, 1, { kind: 'call' })
  hand = act(hand, 2, { kind: 'call' })
  expect(hand).toMatchObject({ street: 'flop', phase: { kind: 'betting', actingSeatId: 1 } })

  hand = act(hand, 1, { kind: 'bet', to: 60 })
  expect(getLegalActions(hand, 2)).toEqual([{ kind: 'fold' }, { kind: 'call', chips: 45 }, { kind: 'all-in', to: 45 }])
  hand = act(hand, 2, { kind: 'call' })
  expect(hand).toMatchObject({ street: 'river', phase: { kind: 'showdown' } })
  expect(hand.players.map((player) => player.committedThisHand)).toEqual([20, 80, 65])
  expect(hand.players.every((player) => !player.folded)).toBe(true)
})

test('ends an uncontested hand on the current street and keeps folded commitments for settlement', () => {
  let hand = start(100, 100, 100)
  hand = act(hand, 0, { kind: 'raise', to: 21 })
  hand = act(hand, 1, { kind: 'fold' })
  hand = act(hand, 2, { kind: 'fold' })

  expect(hand).toMatchObject({
    street: 'preflop', board: [], burnedCards: [], phase: { kind: 'uncontested', winnerSeatId: 0 },
  })
  expect(hand.players.map(({ folded, committedThisHand }) => [folded, committedThisHand])).toEqual([
    [false, 21], [true, 5], [true, 10],
  ])
  expect(getLegalActions(hand, 0)).toEqual([])
})
