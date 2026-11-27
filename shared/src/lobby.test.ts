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

test('room creation and resizing accept only whole player limits from 2 through 16', () => {
  const commandId = '527d467c-8e31-45cb-b37d-1552e94235a5'
  const create = { commandId, type: 'room.create' }
  const resize = { commandId, type: 'room.set-max-players', code: 'AB23CD', lobbyVersion: 0 }
  expect(LobbyCommandSchema.safeParse(create).success).toBe(true)
  expect(LobbyCommandSchema.safeParse(resize).success).toBe(false)
  for (const maxPlayers of [2, 8, 16]) {
    expect(LobbyCommandSchema.safeParse({ ...create, maxPlayers }).success).toBe(true)
    expect(LobbyCommandSchema.safeParse({ ...resize, maxPlayers }).success).toBe(true)
  }
  for (const maxPlayers of [1, 17, 3.5, '16']) {
    expect(LobbyCommandSchema.safeParse({ ...create, maxPlayers }).success).toBe(false)
    expect(LobbyCommandSchema.safeParse({ ...resize, maxPlayers }).success).toBe(false)
  }
})

test('the server command schema accepts six-character invite codes and normalizes case and surrounding spaces', () => {
  const command = {
    commandId: '527d467c-8e31-45cb-b37d-1552e94235a5', type: 'room.enter', code: ' ab23cd ', role: 'spectator',
  }
  expect(LobbyCommandSchema.parse(command)).toMatchObject({ code: 'AB23CD' })
  for (const code of ['AB23C', 'AB23CD4', 'AB23CD45', 'AB23CI', 'AB23CO', 'AB23C0', 'AB23C1']) {
    expect(LobbyCommandSchema.safeParse({ ...command, code }).success).toBe(false)
  }
  expect(LobbyCommandSchema.safeParse({ ...command, host: true }).success).toBe(false)
})
