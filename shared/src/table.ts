import { z } from 'zod'

export const MAX_PLAYERS = 16
export const MAX_STARTING_STACK = 1_000_000
export const LAST_LATE_SEATING_HAND = 3
// Each eligible boundary can add at most one starting stack per chair to play.
export const MAX_TABLE_CHIPS = MAX_PLAYERS * MAX_STARTING_STACK * (1 + LAST_LATE_SEATING_HAND)
export const SeatIdSchema = z.number().int().min(0).max(MAX_PLAYERS - 1)

export const TableChipCountSchema = z.number().int().min(0).max(MAX_TABLE_CHIPS)
const chipCount = TableChipCountSchema
const positiveChips = chipCount.min(1)
export const HandSequenceSchema = z.number().int().positive()

const withdrawalReason = z.enum(['left', 'timeout'])
const exitReason = z.enum(['busted', ...withdrawalReason.options])
const matchExit = z.strictObject({
  seatId: SeatIdSchema,
  displayName: z.string(),
  reason: exitReason,
  retiredChips: chipCount,
})

const lateEntry = z.strictObject({
  seatId: SeatIdSchema,
  displayName: z.string(),
  chips: positiveChips.max(MAX_STARTING_STACK),
  afterHandId: HandSequenceSchema.max(LAST_LATE_SEATING_HAND),
})

export const MatchProgressSchema = z.strictObject({
  totalChips: z.number().int().positive(),
  retiredChips: z.number().int().nonnegative(),
  exits: z.array(matchExit).readonly(),
  lateEntries: z.array(lateEntry).readonly(),
})

export const MatchOutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('winner'), seatId: SeatIdSchema, displayName: z.string() }),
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
const handCategory = z.enum(HAND_CATEGORIES)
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
  category: handCategory.nullable(),
  legalActions: z.array(legalAction).max(5).readonly(),
})

export const SettledTablePlayerSelfSchema = TablePlayerSelfSchema.extend({ holeCards: holeCards.nullable() })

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
    exitReason: exitReason.nullable(),
    stack: chipCount,
    committedThisStreet: chipCount,
    committedThisHand: chipCount,
    folded: z.boolean(),
  })).max(MAX_PLAYERS),
  lastAction: z.strictObject({
    seatId: SeatIdSchema,
    displayName: z.string(),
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
      revealed: z.array(z.strictObject({ seatId: SeatIdSchema, holeCards, category: handCategory })).max(MAX_PLAYERS),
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
export type LateEntry = z.infer<typeof lateEntry>
export type MatchOutcome = z.infer<typeof MatchOutcomeSchema>
export type PlayingTable = z.infer<typeof PlayingTableSchema>
export type SettledTable = z.infer<typeof SettledTableSchema>
