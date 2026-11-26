import { defineConfig } from '@playwright/test'

const host = '127.0.0.1'
const development = `http://${host}:5173`
const production = `http://${host}:3001`

export default defineConfig({
  testDir: './e2e',
  use: { browserName: 'chromium' },
  projects: [
    { name: 'development', use: { baseURL: development } },
    { name: 'production', use: { baseURL: production } },
  ],
  webServer: [
    {
      command: 'npm run dev',
      env: { HOST: host, PORT: '3000' },
      url: `${development}/api/health`,
    },
    {
      command: 'npm start',
      env: { HOST: host, PORT: '3001' },
      url: `${production}/api/health`,
    },
  ],
})
