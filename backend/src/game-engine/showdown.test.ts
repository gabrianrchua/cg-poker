import { DEFAULT_MATCH_SETTINGS } from '@cg-poker/shared'
import { expect, test } from 'vitest'

import {
  applyBettingAction, compareHandRanks, createDeck, rankBestHand, settleHand, startHand,
  type BettingAction, type HandRank, type HandState, type StartHandInput,
} from './index.js'

const deck = createDeck()
const deckByFace = new Map(deck.map((card) => [`${'23456789TJQKA'[card.rank - 2]}${card.suit[0]}`, card]))

function cards(faces: string) {
  return faces.split(' ').map((face) => {
    const card = deckByFace.get(face)
    if (!card) throw new Error(`Unknown card: ${face}`)
    return card
  })
}

function deckFor(holeCardsInDealOrder: readonly string[], boardFaces: string) {
  const pairs = holeCardsInDealOrder.map(cards)
  const holes = [...pairs.map(([first]) => first!), ...pairs.map(([, second]) => second!)]
  const board = cards(boardFaces)
  const [flopBurn, turnBurn, riverBurn, ...remaining] = deck.filter((card) => !holes.includes(card) && !board.includes(card))
  return [...holes, flopBurn!, ...board.slice(0, 3), turnBurn!, board[3]!, riverBurn!, board[4]!, ...remaining]
}

function start(stacks: readonly number[], input: Partial<Omit<StartHandInput, 'seats'>> = {}): HandState {
  return startHand({
    seats: stacks.map((stack, seatId) => ({ seatId, stack })),
    settings: DEFAULT_MATCH_SETTINGS,
    button: { kind: 'first-hand', buttonSeatId: 0 },
    deck,
    ...input,
  })
}

function act(hand: HandState, seatId: number, action: BettingAction): HandState {
  const result = applyBettingAction(hand, seatId, action)
  if (!result.accepted) throw new Error(`${action.kind} from seat ${seatId} was rejected: ${result.reason}`)
  return result.state
}

function settle(hand: HandState) {
  const before = structuredClone(hand)
  const result = settleHand(hand)
  const committed = hand.players.reduce((sum, player) => sum + player.committedThisHand, 0)
  const uncommitted = hand.players.reduce((sum, player) => sum + player.stack, 0)
  expect(result.pots.reduce((sum, pot) => sum + pot.chips, result.refund?.chips ?? 0)).toBe(committed)
  for (const pot of result.pots) {
    expect(pot.awards.reduce((sum, award) => sum + award.chips, 0)).toBe(pot.chips)
  }
  expect(result.stacks.reduce((sum, player) => sum + player.stack, 0)).toBe(committed + uncommitted)
  expect(hand).toEqual(before)
  return result
}

test('orders all nine categories and includes all ranks used to break ties', () => {
  const fixtures: Array<[string, HandRank['category'], number[]]> = [
    ['As Kd 8s 5h 3c 2s 7d', 'high-card', [14, 13, 8, 7, 5]],
    ['As Ad Ks 9h 7c 2s 3d', 'one-pair', [14, 13, 9, 7]],
    ['As Ad Ks Kh 7c 7s 3d', 'two-pair', [14, 13, 7]],
    ['As Ad Ac Kh 7c 2s 3d', 'three-of-a-kind', [14, 13, 7]],
    ['As Kd Qs Jh Tc 2s 3d', 'straight', [14]],
    ['As Ks 8s 7s 5s 3s 2s', 'flush', [14, 13, 8, 7, 5]],
    ['As Ad Ac Kh Kc Ks 3d', 'full-house', [14, 13]],
    ['As Ad Ac Ah Kc 2s 3d', 'four-of-a-kind', [14, 13]],
    ['As Ks Qs Js Ts 4s 3s', 'straight-flush', [14]],
  ]
  let previous: HandRank | undefined
  for (const [faces, category, tiebreakers] of fixtures) {
    const rank = rankBestHand(cards(faces))
    expect(rank).toEqual({ category, tiebreakers })
    if (previous) expect(compareHandRanks(rank, previous)).toBeGreaterThan(0)
    previous = rank
  }
})

test('ranks ace-low straights and straight flushes with five high', () => {
  const wheel = rankBestHand(cards('As 2c 3s 4h 5d'))
  expect(wheel).toEqual({ category: 'straight', tiebreakers: [5] })
  expect(compareHandRanks(rankBestHand(cards('As 2c 3s 4h 5d 6h')), wheel)).toBeGreaterThan(0)
  expect(rankBestHand(cards('As 2s 3s 4s 5s 6d 7h'))).toEqual({ category: 'straight-flush', tiebreakers: [5] })
  expect(rankBestHand(cards('As 2s 3s Qs Ks')).category).toBe('flush')
})

test.each([
  ['As Ad Kc Qh 9s 3d 2c', 'Ah Ac Kd Qs 8h 3s 2d'], // Third kicker.
  ['As Ad Ks Kd 8c 8s 7d', 'Ah Ac Kh Kc 7s 7c 6h'], // Three pairs.
  ['As Ad Ac Kh Kc 2s 3d', 'Ah Ad Ac Qh Qc 2s 3d'], // Pair in a full house.
  ['As Ks Qs 8s 7s 4s 3s', 'Ah Kh Qh 8h 6h 4h 3h'], // Fifth flush card.
])('breaks ties by the last relevant card in %s versus %s', (left, right) => {
  expect(compareHandRanks(rankBestHand(cards(left)), rankBestHand(cards(right)))).toBeGreaterThan(0)
})

test('rejects early settlement and pays an uncontested winner without ranking or revealing cards', () => {
  let hand = start([100, 100, 100])
  expect(() => settleHand(hand)).toThrow('Finish betting before settling a hand.')
  hand = act(hand, 0, { kind: 'raise', to: 21 })
  hand = act(hand, 1, { kind: 'fold' })
  hand = act(hand, 2, { kind: 'fold' })

  expect(hand.board).toEqual([])
  expect(settle(hand)).toEqual({
    kind: 'uncontested',
    winnerSeatId: 0,
    refund: { seatId: 0, chips: 11 },
    pots: [{ chips: 25, eligibleSeatIds: [0], awards: [{ seatId: 0, chips: 25 }] }],
    stacks: [{ seatId: 0, stack: 115 }, { seatId: 1, stack: 95 }, { seatId: 2, stack: 90 }],
  })
})

test('awards the main pot and two side pots to different winners and returns the uncalled excess', () => {
  let hand = start([20, 180, 40, 65, 100], {
    deck: deckFor(['8c Tc', '9h 9d', '7d 7s', 'As Kd', 'Jh Jd'], '2c 4d 7h 9s Jc'),
  })
  hand = act(hand, 3, { kind: 'all-in' })
  hand = act(hand, 4, { kind: 'all-in' })
  hand = act(hand, 0, { kind: 'call' })
  hand = act(hand, 1, { kind: 'fold' })
  hand = act(hand, 2, { kind: 'call' })

  const result = settle(hand)
  expect(result).toMatchObject({
    kind: 'showdown',
    refund: { seatId: 4, chips: 35 },
    pots: [
      { chips: 85, eligibleSeatIds: [2, 3, 4, 0], awards: [{ seatId: 0, chips: 85 }] },
      { chips: 60, eligibleSeatIds: [2, 3, 4], awards: [{ seatId: 2, chips: 60 }] },
      { chips: 50, eligibleSeatIds: [3, 4], awards: [{ seatId: 3, chips: 50 }] },
    ],
    stacks: [
      { seatId: 0, stack: 85 }, { seatId: 1, stack: 175 }, { seatId: 2, stack: 60 },
      { seatId: 3, stack: 50 }, { seatId: 4, stack: 35 },
    ],
  })
  if (result.kind !== 'showdown') throw new Error('Expected a showdown.')
  expect(result.ranks.map(({ seatId }) => seatId)).toEqual([2, 3, 4, 0])
  expect(rankBestHand([...hand.board, ...hand.players[1]!.holeCards]).category).toBe('straight')
})

test('splits a tied side pot once even when a folded player contributed part of it', () => {
  let hand = start([3, 100, 100, 100], {
    settings: { ...DEFAULT_MATCH_SETTINGS, smallBlind: 4 },
    deck: deckFor(['2c 3d', '4c 5d', '6c 7d', '8c 9d'], 'Ts Js Qs Ks As'),
  })
  hand = act(hand, 3, { kind: 'call' })
  hand = act(hand, 0, { kind: 'all-in' })
  hand = act(hand, 1, { kind: 'fold' })
  hand = act(hand, 2, { kind: 'check' })
  for (let street = 0; street < 3; street++) {
    hand = act(hand, 2, { kind: 'check' })
    hand = act(hand, 3, { kind: 'check' })
  }

  expect(settle(hand)).toMatchObject({
    kind: 'showdown',
    refund: null,
    pots: [
      {
        chips: 12, eligibleSeatIds: [2, 3, 0],
        awards: [{ seatId: 2, chips: 4 }, { seatId: 3, chips: 4 }, { seatId: 0, chips: 4 }],
      },
      { chips: 15, eligibleSeatIds: [2, 3], awards: [{ seatId: 2, chips: 8 }, { seatId: 3, chips: 7 }] },
    ],
  })
})

test('awards a side pot with one live contender when its other contributor folded', () => {
  let hand = start([3, 100, 100, 100], {
    deck: deckFor(['8c Tc', '5s 6s', 'As Kd', 'Jh Jd'], '2c 4d 7h 9s Jc'),
  })
  hand = act(hand, 3, { kind: 'call' })
  hand = act(hand, 0, { kind: 'all-in' })
  hand = act(hand, 1, { kind: 'fold' })
  hand = act(hand, 2, { kind: 'check' })
  hand = act(hand, 2, { kind: 'check' })
  hand = act(hand, 3, { kind: 'bet', to: 10 })
  hand = act(hand, 2, { kind: 'fold' })

  expect(settle(hand)).toMatchObject({
    kind: 'showdown',
    refund: { seatId: 3, chips: 10 },
    pots: [
      { chips: 12, eligibleSeatIds: [3, 0], awards: [{ seatId: 0, chips: 12 }] },
      { chips: 16, eligibleSeatIds: [3], awards: [{ seatId: 3, chips: 16 }] },
    ],
  })
})

test('awards successive odd chips clockwise from a vacant button when the live players play the board', () => {
  let hand = start([100, 100, 0, 0, 0, 100, 0, 100], {
    settings: { ...DEFAULT_MATCH_SETTINGS, smallBlind: 2 },
    button: { kind: 'next-hand', previous: { buttonSeatId: 3, smallBlindSeatId: 4, bigBlindSeatId: 5 } },
    deck: deckFor(['2c 3d', '4c 5d', '6c 7d', '8c 9d'], 'Ts Js Qs Ks As'),
  })
  hand = act(hand, 0, { kind: 'call' })
  hand = act(hand, 1, { kind: 'call' })
  hand = act(hand, 5, { kind: 'fold' })
  hand = act(hand, 7, { kind: 'check' })
  for (let street = 0; street < 3; street++) {
    for (const seatId of [7, 0, 1]) hand = act(hand, seatId, { kind: 'check' })
  }

  expect(settle(hand)).toMatchObject({
    kind: 'showdown',
    pots: [{
      chips: 32, eligibleSeatIds: [7, 0, 1],
      awards: [{ seatId: 7, chips: 11 }, { seatId: 0, chips: 11 }, { seatId: 1, chips: 10 }],
    }],
  })
})

test('returns chips above a short blind when both players are forced all-in', () => {
  const hand = start([3, 4], { deck: deckFor(['2c 3d', '4c 5d'], 'Ts Js Qs Ks As') })
  expect(settle(hand)).toMatchObject({
    kind: 'showdown',
    refund: { seatId: 1, chips: 1 },
    pots: [{ chips: 6, awards: [{ seatId: 1, chips: 3 }, { seatId: 0, chips: 3 }] }],
    stacks: [{ seatId: 0, stack: 3 }, { seatId: 1, stack: 4 }],
  })
})
