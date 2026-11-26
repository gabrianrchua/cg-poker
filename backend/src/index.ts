import { accessSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { createPokerServer } from './server.js'

const host = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 3000)

if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('PORT must be an integer between 1 and 65535.')
}

const frontendDistPath = process.argv.includes('--dev')
  ? undefined
  : fileURLToPath(new URL('../../frontend/dist', import.meta.url))

if (frontendDistPath) {
  try {
    accessSync(new URL('../../frontend/dist/index.html', import.meta.url))
  } catch (error) {
    throw new Error('Unable to read the built frontend. Run npm run build before npm start.', { cause: error })
  }
}

const { httpServer, io } = createPokerServer(frontendDistPath)

httpServer.listen(port, host, () => {
  console.log(`CG Poker listening on ${host}:${port}`)
})

function shutdown() {
  void io.close()
}

process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
