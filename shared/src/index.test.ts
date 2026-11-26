import { expect, test } from 'vitest'

import { HEALTH_RESPONSE, HealthResponseSchema } from './index.js'

test('the health response matches the strict public contract', () => {
  expect(HealthResponseSchema.parse(HEALTH_RESPONSE)).toEqual({ status: 'ok' })
  expect(HealthResponseSchema.safeParse({ status: 'ok', details: {} }).success).toBe(false)
})
