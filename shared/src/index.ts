import { z } from 'zod'

export * from './lobby.js'
export * from './table.js'

export const HealthResponseSchema = z.strictObject({
  status: z.literal('ok'),
})

export type HealthResponse = z.infer<typeof HealthResponseSchema>

export const HEALTH_RESPONSE: HealthResponse = { status: 'ok' }
