import { createServer } from 'node:http'
import { extname } from 'node:path'

import { HEALTH_RESPONSE } from '@cg-poker/shared'
import express from 'express'
import { Server as SocketServer } from 'socket.io'

export function createPokerServer(frontendDistPath?: string) {
  const app = express()
  const httpServer = createServer(app)
  const io = new SocketServer(httpServer, { serveClient: false })

  app.get('/api/health', (_request, response) => {
    response.json(HEALTH_RESPONSE)
  })

  app.use('/api', (_request, response) => {
    response.status(404).json({ error: 'not-found' })
  })

  if (frontendDistPath) {
    app.use(express.static(frontendDistPath))
    app.get('/{*path}', (request, response, next) => {
      if (extname(request.path) || !request.accepts('html')) {
        next()
        return
      }

      response.sendFile('index.html', { root: frontendDistPath })
    })
  }

  return { httpServer, io }
}
