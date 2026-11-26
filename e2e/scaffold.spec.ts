import { expect, test } from '@playwright/test'

test('serves the homepage and health check and accepts a WebSocket connection', async ({ page, request }) => {
  const health = await request.get('/api/health')
  expect(health.ok()).toBe(true)
  await expect(health.json()).resolves.toEqual({ status: 'ok' })
  expect((await request.get('/api/missing')).status()).toBe(404)

  await page.setViewportSize({ width: 320, height: 640 })
  await page.goto('/')
  await expect(page.getByRole('heading', { name: 'CG Poker', level: 1 })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)

  const openingPacket = await page.evaluate(() => new Promise<string>((resolve, reject) => {
    const endpoint = new URL('/socket.io/?EIO=4&transport=websocket', window.location.href)
    endpoint.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    const socket = new WebSocket(endpoint)

    socket.addEventListener('message', (event: MessageEvent<string>) => {
      socket.close()
      resolve(event.data)
    }, { once: true })
    socket.addEventListener('error', () => reject(new Error('WebSocket connection failed.')), { once: true })
  }))

  expect(openingPacket).toMatch(/^0\{.*"sid":/)
})
