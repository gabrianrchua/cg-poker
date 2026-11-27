import { expect, test } from '@playwright/test'

test('serves the homepage and health check and upgrades the app connection to WebSocket', async ({ page, request, baseURL }) => {
  const health = await request.get('/api/health')
  expect(health.ok()).toBe(true)
  await expect(health.json()).resolves.toEqual({ status: 'ok' })
  expect((await request.get('/api/missing')).status()).toBe(404)

  let upgradedURL: URL | undefined
  let joinedOverWebSocket = false
  page.on('websocket', (socket) => {
    const url = new URL(socket.url())
    if (url.pathname !== '/socket.io/' || !url.searchParams.has('sid')) return
    socket.on('framesent', ({ payload }) => {
      if (payload === '5') upgradedURL = url
      if (upgradedURL === url && typeof payload === 'string' && payload.includes('"session.bootstrap"')) {
        joinedOverWebSocket = true
      }
    })
  })

  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'CG Poker', level: 1 })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  await expect.poll(() => upgradedURL?.protocol).toBe(baseURL?.startsWith('https:') ? 'wss:' : 'ws:')
  await page.getByLabel('Display name').fill('Connection check')
  await page.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Create a room' })).toBeVisible()
  await expect.poll(() => joinedOverWebSocket).toBe(true)
})
