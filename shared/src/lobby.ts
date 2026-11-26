import { z } from 'zod'

export const MIN_PLAYERS = 2
export const MAX_PLAYERS = 8
export const MAX_STARTING_STACK = 1_000_000
export const MAX_DISPLAY_NAME_LENGTH = 24
export const ROOM_CODE_LENGTH = 8
export const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'

export const RoomCodeSchema = z.string().trim().toUpperCase().regex(
  new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`, 'u'),
  'Enter the eight-character room code from your invite.',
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

export const LobbyCommandSchema = z.discriminatedUnion('type', [
  z.strictObject({ commandId, type: z.literal('session.bootstrap'), displayName: DisplayNameSchema }),
  z.strictObject({ commandId, type: z.literal('room.create') }),
  z.strictObject({ commandId, type: z.literal('room.inspect'), ...roomTarget }),
  z.strictObject({ commandId, type: z.literal('room.enter'), ...roomTarget, role: z.enum(['player', 'spectator']) }),
  z.strictObject({ commandId, type: z.literal('room.leave'), ...roomTarget }),
  z.strictObject({ commandId, type: z.literal('room.settings'), ...lobbyTarget, settings: MatchSettingsSchema }),
  z.strictObject({ commandId, type: z.literal('room.ready'), ...lobbyTarget, ready: z.boolean() }),
  z.strictObject({ commandId, type: z.literal('room.start'), ...lobbyTarget }),
])

export type LobbyCommand = z.infer<typeof LobbyCommandSchema>
type WithoutCommandId<T> = T extends LobbyCommand ? Omit<T, 'commandId'> : never
export type LobbyCommandInput = WithoutCommandId<LobbyCommand>

// The locked lobby is the handoff point to the game engine once it can deal.
const stage = z.enum(['waiting', 'locked'])
const seatId = z.number().int().min(0).max(MAX_PLAYERS - 1)

export const RoomEntrySchema = z.strictObject({
  code: RoomCodeSchema,
  stage,
  playerCount: z.number().int().min(0).max(MAX_PLAYERS),
})

export const RoomSnapshotSchema = z.strictObject({
  code: RoomCodeSchema,
  stage,
  revision: version,
  lobbyVersion: version,
  settings: MatchSettingsSchema,
  seats: z.array(z.strictObject({
    seatId,
    displayName: DisplayNameSchema,
    host: z.boolean(),
    connected: z.boolean(),
    ready: z.boolean(),
  })).max(MAX_PLAYERS),
  spectatorCount: z.number().int().nonnegative(),
  self: z.discriminatedUnion('role', [
    z.strictObject({ role: z.literal('spectator') }),
    z.strictObject({ role: z.literal('player'), seatId, canStart: z.boolean() }),
  ]),
})

const ackResult = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('updated') }),
  z.strictObject({ kind: z.literal('room-entry'), entry: RoomEntrySchema }),
  z.strictObject({ kind: z.literal('session'), guest: GuestIdentitySchema, reconnectCredential }),
])

export const CommandErrorCodeSchema = z.enum([
  'invalid-command', 'guest-required', 'not-found', 'already-in-room', 'not-in-room',
  'room-full', 'seating-closed', 'player-required', 'host-required', 'stale-lobby', 'not-ready',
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
}

export interface ServerToClientEvents {
  'session.state': (guest: GuestIdentity | null) => void
  'room.snapshot': (room: RoomSnapshot | null) => void
}
