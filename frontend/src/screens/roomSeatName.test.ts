import { expect, test } from 'vitest'

import { roomSeatName } from './roomSeatName'

const firstSam = { seatId: 0, displayName: 'Sam' }
const secondSam = { seatId: 2, displayName: 'Sam' }

test('uses stable seat numbers for duplicate names in any roster order', () => {
  const room = { seats: [secondSam, firstSam] }
  expect(roomSeatName(room, firstSam)).toBe('Sam (Seat 1)')
  expect(roomSeatName(room, secondSam)).toBe('Sam (Seat 3)')
})

test('distinguishes historical participants from current occupants using their seats', () => {
  const room = {
    seats: [firstSam, { seatId: secondSam.seatId, displayName: 'Lee' }],
    table: { players: [firstSam, secondSam] },
  }
  expect(roomSeatName(room, firstSam)).toBe('Sam (Seat 1)')
  expect(roomSeatName(room, secondSam)).toBe('Sam (Seat 3)')
  expect(roomSeatName(room, room.seats[1]!)).toBe('Lee')
  expect(roomSeatName({ seats: [firstSam], table: { players: [firstSam] } }, firstSam)).toBe('Sam')
})
