import { defineConfig } from '@playwright/test'

const host = '127.0.0.1'
const development = `http://${host}:5173`
const production = `http://${host}:3001`
const https = `https://${host}:3443`
const httpsSmoke = process.env.POKER_TEST_HTTPS === '1'
const productionServer = {
  command: 'npm start',
  env: { HOST: host, PORT: '3001' },
  url: `${production}/api/health`,
}

export default defineConfig({
  testDir: './e2e',
  use: { browserName: 'chromium' },
  projects: httpsSmoke ? [
    { name: 'https', use: { baseURL: https, ignoreHTTPSErrors: true } },
  ] : [
    { name: 'development', use: { baseURL: development } },
    { name: 'production', use: { baseURL: production } },
  ],
  webServer: httpsSmoke ? [
    productionServer,
    { command: 'node e2e/support/https-proxy.mjs', url: `${https}/api/health`, ignoreHTTPSErrors: true },
  ] : [
    {
      command: 'npm run dev',
      env: { HOST: host, PORT: '3000' },
      url: `${development}/api/health`,
    },
    productionServer,
  ],
})
