import { z } from 'zod'

export const MAX_PLAYERS = 8
export const MAX_STARTING_STACK = 1_000_000
export const SeatIdSchema = z.number().int().min(0).max(MAX_PLAYERS - 1)

const chipCount = z.number().int().min(0).max(MAX_PLAYERS * MAX_STARTING_STACK)
const positiveChips = chipCount.min(1)
export const HandSequenceSchema = z.number().int().positive()

const withdrawalReason = z.enum(['left', 'timeout'])
const matchExit = z.strictObject({
  seatId: SeatIdSchema,
  displayName: z.string(),
  reason: z.enum(['busted', ...withdrawalReason.options]),
  retiredChips: chipCount,
})

export const MatchProgressSchema = z.strictObject({
  totalChips: positiveChips,
  retiredChips: chipCount,
  exits: z.array(matchExit).max(MAX_PLAYERS).readonly(),
})

export const MatchOutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('winner'), seatId: SeatIdSchema }),
  z.strictObject({ kind: z.literal('bots-remaining') }),
  z.strictObject({ kind: z.literal('closed') }),
])

export const CARD_RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14] as const
export const CARD_SUITS = ['clubs', 'diamonds', 'hearts', 'spades'] as const
export const HAND_CATEGORIES = [
  'high-card', 'one-pair', 'two-pair', 'three-of-a-kind', 'straight', 'flush',
  'full-house', 'four-of-a-kind', 'straight-flush',
] as const

export const CardSchema = z.strictObject({ rank: z.literal(CARD_RANKS), suit: z.enum(CARD_SUITS) }).readonly()
const holeCards = z.tuple([CardSchema, CardSchema]).readonly()
const street = z.enum(['preflop', 'flop', 'turn', 'river'])

export const BettingActionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['check', 'call', 'fold', 'all-in']) }).readonly(),
  z.strictObject({ kind: z.enum(['bet', 'raise']), to: positiveChips }).readonly(),
])

const legalAction = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.enum(['check', 'fold']) }).readonly(),
  z.strictObject({ kind: z.literal('call'), chips: positiveChips }).readonly(),
  z.strictObject({ kind: z.enum(['bet', 'raise']), minTo: positiveChips, maxTo: positiveChips }).readonly(),
  z.strictObject({ kind: z.literal('all-in'), to: positiveChips }).readonly(),
])

export const TablePlayerSelfSchema = z.strictObject({
  role: z.literal('player'),
  seatId: SeatIdSchema,
  holeCards,
  legalActions: z.array(legalAction).max(5).readonly(),
})

const publicTable = z.strictObject({
  handId: HandSequenceSchema,
  street,
  board: z.array(CardSchema).max(5).readonly(),
  positions: z.strictObject({
    buttonSeatId: SeatIdSchema,
    smallBlindSeatId: SeatIdSchema,
    bigBlindSeatId: SeatIdSchema,
  }),
  players: z.array(z.strictObject({
    seatId: SeatIdSchema,
    displayName: z.string(),
    kind: z.enum(['human', 'bot']),
    connected: z.boolean(),
    reconnectUntil: z.number().int().positive().nullable(),
    withdrawal: withdrawalReason.nullable(),
    stack: chipCount,
    committedThisStreet: chipCount,
    committedThisHand: chipCount,
    folded: z.boolean(),
  })).max(MAX_PLAYERS),
  lastAction: z.strictObject({
    seatId: SeatIdSchema,
    action: BettingActionSchema,
    chipsPaid: chipCount,
    street,
    automatic: withdrawalReason.nullable(),
  }).nullable(),
})

export const PlayingTableSchema = publicTable.extend({
  turn: z.strictObject({ turnId: HandSequenceSchema, seatId: SeatIdSchema }),
  committedChips: chipCount,
})

const chipAward = z.strictObject({ seatId: SeatIdSchema, chips: positiveChips })

export const SettledTableSchema = publicTable.extend({
  result: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('uncontested'), winnerSeatId: SeatIdSchema }),
    z.strictObject({
      kind: z.literal('showdown'),
      revealed: z.array(z.strictObject({ seatId: SeatIdSchema, holeCards, category: z.enum(HAND_CATEGORIES) })).max(MAX_PLAYERS),
    }),
  ]),
  pots: z.array(z.strictObject({
    chips: positiveChips,
    eligibleSeatIds: z.array(SeatIdSchema).max(MAX_PLAYERS).readonly(),
    awards: z.array(chipAward).max(MAX_PLAYERS).readonly(),
  })).max(MAX_PLAYERS).readonly(),
  refund: chipAward.nullable(),
})

export type Card = z.infer<typeof CardSchema>
export type BettingAction = z.infer<typeof BettingActionSchema>
export type LegalAction = z.infer<typeof legalAction>
export type Street = z.infer<typeof street>
export type WithdrawalReason = z.infer<typeof withdrawalReason>
export type MatchExit = z.infer<typeof matchExit>
export type MatchOutcome = z.infer<typeof MatchOutcomeSchema>
export type PlayingTable = z.infer<typeof PlayingTableSchema>
export type SettledTable = z.infer<typeof SettledTableSchema>
