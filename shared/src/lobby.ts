import { z } from 'zod'

import {
  BettingActionSchema, HandSequenceSchema, MatchOutcomeSchema, MatchProgressSchema, MAX_PLAYERS, MAX_STARTING_STACK,
  PlayingTableSchema, SeatIdSchema, SettledTablePlayerSelfSchema, SettledTableSchema, TableChipCountSchema, TablePlayerSelfSchema,
} from './table.js'

export const MIN_PLAYERS = 2
export const DEFAULT_MAX_PLAYERS = 8
export const MAX_DISPLAY_NAME_LENGTH = 24
export const ROOM_CODE_LENGTH = 6
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

export const RoomCodeSchema = z.string().trim().toUpperCase().regex(
  new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`, 'u'),
  `Enter the ${ROOM_CODE_LENGTH}-character room code from your invite.`,
)

export const DisplayNameSchema = z.string().trim()
  .min(1, 'Enter a display name.')
  .max(MAX_DISPLAY_NAME_LENGTH, 'Display names can be up to 24 characters.')
  .refine((value) => !/\p{Cc}/u.test(value), 'Use a display name without control characters.')

const chipCount = z.number().int().min(1).max(MAX_STARTING_STACK)

export const MatchSettingsSchema = z.strictObject({
  startingStack: chipCount.min(2),
  smallBlind: chipCount,
  bigBlind: chipCount.min(2),
}).refine(({ smallBlind, bigBlind }) => smallBlind < bigBlind, {
  path: ['smallBlind'],
  message: 'The small blind must be lower than the big blind.',
}).refine(({ bigBlind, startingStack }) => bigBlind <= startingStack, {
  path: ['bigBlind'],
  message: 'The big blind must fit within the starting stack.',
})

export type MatchSettings = z.infer<typeof MatchSettingsSchema>

export const DEFAULT_MATCH_SETTINGS: Readonly<MatchSettings> = {
  startingStack: 1000,
  smallBlind: 5,
  bigBlind: 10,
}

const reconnectCredential = z.string().regex(/^[A-Za-z0-9_-]{43}$/u)
export const SocketAuthSchema = z.strictObject({ reconnectCredential: reconnectCredential.optional() })
export const GuestIdentitySchema = z.strictObject({ displayName: DisplayNameSchema })

const commandId = z.uuid()
const version = z.number().int().nonnegative()
const roomTarget = { code: RoomCodeSchema }
const lobbyTarget = { ...roomTarget, lobbyVersion: version }

export const RoomVisibilitySchema = z.enum(['private', 'public'])
export type RoomVisibility = z.infer<typeof RoomVisibilitySchema>
const maxPlayersSchema = z.number().int().min(MIN_PLAYERS).max(MAX_PLAYERS)

export const LobbyCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ commandId, type: z.literal('session.bootstrap'), displayName: DisplayNameSchema }),
  z.strictObject({
    commandId, type: z.literal('room.create'), visibility: RoomVisibilitySchema.optional(), maxPlayers: maxPlayersSchema.optional(),
  }),
  z.strictObject({ commandId, type: z.literal('room.set-visibility'), ...roomTarget, visibility: RoomVisibilitySchema }),
  z.strictObject({ commandId, type: z.literal('room.set-max-players'), ...lobbyTarget, maxPlayers: maxPlayersSchema }),
  z.strictObject({ commandId, type: z.literal('room.inspect'), ...roomTarget }),
  z.strictObject({
    commandId, type: z.literal('room.enter'), ...roomTarget,
    role: z.enum(['player', 'spectator']), publicOnly: z.literal(true).optional(),
  }),
  z.strictObject({ commandId, type: z.literal('room.leave'), ...roomTarget, expectedRole: z.enum(['player', 'spectator']).optional() }),
  z.strictObject({ commandId, type: z.literal('room.settings'), ...lobbyTarget, settings: MatchSettingsSchema }),
  z.strictObject({
    commandId, type: z.literal('room.ready'), ...lobbyTarget, ready: z.boolean(), settings: MatchSettingsSchema.optional(),
  }).refine(({ ready, settings }) => ready || settings === undefined),
  z.strictObject({ commandId, type: z.literal('room.add-bot'), ...lobbyTarget }),
  z.strictObject({ commandId, type: z.literal('room.remove-bot'), ...lobbyTarget, seatId: SeatIdSchema }),
  z.strictObject({ commandId, type: z.literal('room.takeover'), ...roomTarget, seatId: SeatIdSchema }),
  z.strictObject({ commandId, type: z.literal('room.cancel-takeover'), ...roomTarget }),
  z.strictObject({ commandId, type: z.literal('room.cancel-late-seat'), ...roomTarget }),
  z.strictObject({ commandId, type: z.literal('room.propose-replacement'), ...roomTarget, seatId: SeatIdSchema, reconnectUntil: HandSequenceSchema }),
  z.strictObject({ commandId, type: z.literal('room.vote-replacement'), ...roomTarget, proposalId: z.uuid(), vote: z.enum(['approve', 'reject']) }),
  z.strictObject({
    commandId, type: z.literal('table.act'), ...roomTarget,
    handId: HandSequenceSchema, turnId: HandSequenceSchema, action: BettingActionSchema,
  }),
  z.strictObject({ commandId, type: z.literal('table.deal-next'), ...roomTarget, handId: HandSequenceSchema }),
])

export type LobbyCommand = z.infer<typeof LobbyCommandSchema>
type WithoutCommandId<T> = T extends LobbyCommand ? Omit<T, 'commandId'> : never
export type LobbyCommandInput = WithoutCommandId<LobbyCommand>

const stage = z.enum(['waiting', 'playing', 'between-hands', 'finished'])
const namedSeat = z.strictObject({ seatId: SeatIdSchema, displayName: DisplayNameSchema })
const playerSeat = namedSeat.extend({ kind: z.enum(['human', 'bot']) })
const lateSeating = z.strictObject({
  status: z.enum(['open', 'full', 'closed', 'ineligible', 'reserved']),
  startingStack: chipCount.min(2),
}).nullable()
const seatCount = z.number().int().min(0).max(MAX_PLAYERS)

const publicRoom = z.strictObject({
  code: RoomCodeSchema,
  hostName: DisplayNameSchema,
  stage: stage.exclude(['finished']),
  playerCount: seatCount,
  maxPlayers: maxPlayersSchema,
  openSeatCount: seatCount,
  takeoverSeatCount: seatCount,
})

export const PublicRoomsSchema = z.array(publicRoom)
export type PublicRoom = z.infer<typeof publicRoom>

export const RoomEntrySchema = z.strictObject({
  code: RoomCodeSchema,
  stage,
  playerCount: seatCount,
  maxPlayers: maxPlayersSchema,
  seats: z.array(playerSeat).max(MAX_PLAYERS),
  takeoverSeats: z.array(namedSeat).max(MAX_PLAYERS),
  lateSeating,
})

const snapshotFields = {
  code: RoomCodeSchema,
  visibility: RoomVisibilitySchema,
  maxPlayers: maxPlayersSchema,
  revision: version,
  lobbyVersion: version,
  settings: MatchSettingsSchema,
  seats: z.array(playerSeat.extend({
    host: z.boolean(),
    connected: z.boolean(),
    ready: z.boolean(),
    reconnectUntil: HandSequenceSchema.nullable(),
    nextHandStack: TableChipCountSchema.nullable(),
  })).max(MAX_PLAYERS),
  spectatorCount: z.number().int().nonnegative(),
  canTakeOver: z.boolean(),
  takeovers: z.array(z.strictObject({ seatId: SeatIdSchema, isMine: z.boolean() })).max(MAX_PLAYERS),
  lateSeating,
  replacement: z.strictObject({
    proposalId: z.uuid(),
    targetSeatId: SeatIdSchema,
    proposerSeatId: SeatIdSchema,
    approvalCount: z.number().int().min(1).max(MAX_PLAYERS),
    requiredApprovals: z.number().int().min(1).max(MAX_PLAYERS),
    voter: z.enum(['eligible', 'approved', 'ineligible']),
  }).nullable(),
}

const spectatorSelf = z.strictObject({ role: z.literal('spectator') })
const tableSelf = z.discriminatedUnion('role', [spectatorSelf, TablePlayerSelfSchema])
const settledSelf = z.discriminatedUnion('role', [spectatorSelf, SettledTablePlayerSelfSchema])

const waitingRoom = z.strictObject({
  ...snapshotFields,
  stage: z.literal('waiting'),
  self: z.discriminatedUnion('role', [
    spectatorSelf,
    z.strictObject({ role: z.literal('player'), seatId: SeatIdSchema }),
  ]),
})

export const RoomSnapshotSchema = z.discriminatedUnion('stage', [
  waitingRoom,
  z.strictObject({ ...snapshotFields, stage: z.literal('playing'), match: MatchProgressSchema, table: PlayingTableSchema, self: tableSelf }),
  z.strictObject({
    ...snapshotFields, stage: z.literal('between-hands'), match: MatchProgressSchema,
    table: SettledTableSchema, self: settledSelf, canDealNext: z.boolean(),
  }),
  z.strictObject({
    ...snapshotFields, stage: z.literal('finished'), match: MatchProgressSchema,
    table: SettledTableSchema, self: settledSelf, outcome: MatchOutcomeSchema,
  }),
])

export const RoomUpdateSchema = z.strictObject({
  sequence: HandSequenceSchema,
  room: RoomSnapshotSchema.nullable(),
})

const ackResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('updated') }),
  z.strictObject({ kind: z.literal('room-entry'), entry: RoomEntrySchema }),
  z.strictObject({ kind: z.literal('session'), guest: GuestIdentitySchema, reconnectCredential }),
])

export const CommandErrorCodeSchema = z.enum([
  'invalid-command', 'guest-required', 'not-found', 'already-in-room', 'not-in-room',
  'room-full', 'seating-closed', 'player-required', 'host-required', 'stale-lobby',
  'bot-not-found', 'too-many-human-players',
  'late-seat-ineligible', 'seat-reserved',
  'takeover-unavailable', 'takeover-pending', 'replacement-unavailable', 'replacement-active', 'replacement-stale', 'seat-changed',
  'stale-turn', 'illegal-action', 'hand-in-progress', 'stale-hand', 'match-finished', 'reconnect-pending',
])

export const LobbyAcknowledgementSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), result: ackResult }),
  z.strictObject({ ok: z.literal(false), code: CommandErrorCodeSchema, message: z.string().min(1).max(200) }),
])

export type GuestIdentity = z.infer<typeof GuestIdentitySchema>
export type RoomEntry = z.infer<typeof RoomEntrySchema>
export type RoomSnapshot = z.infer<typeof RoomSnapshotSchema>
export type CommandErrorCode = z.infer<typeof CommandErrorCodeSchema>
export type LobbyAcknowledgement = z.infer<typeof LobbyAcknowledgementSchema>

export interface ClientToServerEvents {
  command: (command: LobbyCommand, acknowledge: (response: LobbyAcknowledgement) => void) => void
  'lobby.subscribe': (acknowledge: (rooms: PublicRoom[] | null) => void) => void
  'lobby.unsubscribe': () => void
}

export interface ServerToClientEvents {
  'session.state': (guest: GuestIdentity | null) => void
  'lobby.rooms': (rooms: PublicRoom[]) => void
  'room.snapshot': (update: z.infer<typeof RoomUpdateSchema>) => void
}
