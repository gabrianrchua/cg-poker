import type { BettingAction, Card, LegalAction } from '@cg-poker/shared'

import { compareHandRanks, createDeck, rankBestHand } from '../game-engine/index.js'

interface BotDecision {
  readonly holeCards: readonly [Card, Card]
  readonly board: readonly Card[]
  readonly legalActions: readonly LegalAction[]
  readonly stack: number
  readonly committedThisStreet: number
  readonly pot: number
  readonly bigBlind: number
}

type Strength = 'weak' | 'draw' | 'playable' | 'strong' | 'premium' | 'plays-board'

const standardDeck = createDeck()

export function chooseBotAction(decision: BotDecision): BettingAction {
  const { holeCards, board, legalActions, stack, committedThisStreet, pot, bigBlind } = decision
  const preflop = board.length === 0
  const strength = preflop ? startingHand(holeCards) : madeHand(holeCards, board)
  const call = legalActions.find((action) => action.kind === 'call')
  const wager = legalActions.find((action) => 'minTo' in action)

  if (wager && (strength === 'strong' || strength === 'premium')) {
    const target = preflop ? 3 * bigBlind : committedThisStreet + (call?.chips ?? 0) + Math.floor(pot / 2)
    const to = Math.min(wager.maxTo, Math.max(wager.minTo, target))
    if (strength === 'premium' || to - committedThisStreet <= Math.max(3 * bigBlind, Math.floor(pot * 0.75))) {
      return { kind: wager.kind, to }
    }
  }
  if (call) {
    if (strength === 'plays-board' && isUnbeatableBoard(board, holeCards)) return { kind: 'call' }
    const price = call.chips / (pot + call.chips)
    if (strength === 'premium'
      || (strength === 'strong' && (price <= 1 / 3 || call.chips <= 2 * bigBlind))
      || (strength === 'playable' && call.chips < stack && (price <= 1 / 4 || call.chips <= bigBlind))
      || (strength === 'draw' && price <= (board.length === 3 ? 1 / 4 : 1 / 5))) {
      return { kind: 'call' }
    }
  } else if (legalActions.some((action) => action.kind === 'check')) {
    if (strength === 'premium' && !wager && legalActions.some((action) => action.kind === 'all-in')) {
      return { kind: 'all-in' }
    }
    return { kind: 'check' }
  }
  return { kind: 'fold' }
}

function isUnbeatableBoard(board: readonly Card[], holeCards: readonly [Card, Card]): boolean {
  const boardRank = rankBestHand(board)
  if (boardRank.category === 'straight-flush' && boardRank.tiebreakers[0] === 14) return true

  // The board and the bot's own cards are the only cards it can rule out.
  const knownCards = [...board, ...holeCards]
  const unseen = standardDeck.filter((card) => !knownCards.some(({ rank, suit }) => card.rank === rank && card.suit === suit))
  for (const [index, first] of unseen.entries()) {
    for (let next = index + 1; next < unseen.length; next++) {
      const opponentRank = rankBestHand([...board, first, unseen[next]!])
      if (compareHandRanks(opponentRank, boardRank) > 0) return false
    }
  }
  return true
}

function startingHand([first, second]: readonly [Card, Card]): Strength {
  const high = Math.max(first.rank, second.rank)
  const low = Math.min(first.rank, second.rank)
  const suited = first.suit === second.suit

  if ((high === low && high >= 12) || (high === 14 && low === 13)) return 'premium'
  if ((high === low && high >= 9) || (high === 14 && low >= 11) || (suited && high === 13 && low === 12)) return 'strong'
  if (high === low || low >= 10 || (suited && (high === 14 || (low >= 6 && high === low + 1)))) return 'playable'
  return 'weak'
}

function madeHand(holeCards: readonly [Card, Card], board: readonly Card[]): Strength {
  const cards = [...holeCards, ...board]
  const rank = rankBestHand(cards)
  const boardRanks = new Set<number>(board.map((card) => card.rank))
  const hasHoleRank = (value: number) => holeCards.some((card) => card.rank === value)

  if (board.length === 5) {
    const publicRank = rankBestHand(board)
    if (compareHandRanks(rank, publicRank) === 0) return 'plays-board'
    // A stronger kicker on a made board can justify a call but rarely a raise.
    if (rank.category === publicRank.category && rank.category !== 'high-card'
      && rank.category !== 'flush' && rank.category !== 'straight'
      && rank.tiebreakers[0] === publicRank.tiebreakers[0]
      && (rank.category !== 'two-pair' || rank.tiebreakers[1] === publicRank.tiebreakers[1])) return 'playable'
  }

  switch (rank.category) {
    case 'straight-flush':
    case 'four-of-a-kind':
    case 'full-house':
    case 'flush':
    case 'straight':
      return 'premium'
    case 'three-of-a-kind':
      if (hasHoleRank(rank.tiebreakers[0]!)) return 'strong'
      break
    case 'two-pair':
      if (rank.tiebreakers.slice(0, 2).some(hasHoleRank)) return 'strong'
      break
    case 'one-pair':
      if (hasHoleRank(rank.tiebreakers[0]!)) return 'playable'
      break
  }

  if (board.length === 5) return 'weak'
  if (holeCards.some(({ suit }) => cards.filter((card) => card.suit === suit).length === 4)) return 'draw'

  const ranks = new Set<number>(cards.map((card) => card.rank))
  for (let low = 2; low <= 10; low++) {
    const four = [low, low + 1, low + 2, low + 3]
    if (four.every((value) => ranks.has(value)) && four.some((value) => !boardRanks.has(value))) return 'draw'
  }
  return 'weak'
}
