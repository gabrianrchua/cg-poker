import { expect, test } from 'vitest'

import { LobbyCommandSchema, MatchSettingsSchema } from './lobby.js'

test('match settings require ordered integer blinds funded by the starting stack', () => {
  expect(MatchSettingsSchema.safeParse({ startingStack: 100, smallBlind: 5, bigBlind: 10 }).success).toBe(true)
  for (const settings of [
    { startingStack: 100, smallBlind: 5, bigBlind: 5 },
    { startingStack: 8, smallBlind: 5, bigBlind: 10 },
    { startingStack: 1_000_001, smallBlind: 5, bigBlind: 10 },
    { startingStack: 100, smallBlind: 2.5, bigBlind: 10 },
  ]) {
    expect(MatchSettingsSchema.safeParse(settings).success).toBe(false)
  }
})

test('the server command schema normalizes invite codes and rejects unknown fields', () => {
  const command = {
    commandId: '527d467c-8e31-45cb-b37d-1552e94235a5', type: 'room.enter', code: ' ab23cd45 ', role: 'spectator',
  }
  expect(LobbyCommandSchema.parse(command)).toMatchObject({ code: 'AB23CD45' })
  expect(LobbyCommandSchema.safeParse({ ...command, host: true }).success).toBe(false)
})
