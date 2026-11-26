import {
  LobbyCommandSchema,
  SocketAuthSchema,
  type ClientToServerEvents,
  type ServerToClientEvents,
} from '@cg-poker/shared'
import type { Server } from 'socket.io'

import { LobbyService } from '../room-service/service.js'

export function registerLobby(io: Server<ClientToServerEvents, ServerToClientEvents>): void {
  const lobby = new LobbyService((connectionId, snapshot) => {
    io.sockets.sockets.get(connectionId)?.emit('room.snapshot', snapshot)
  })

  io.on('connection', (socket) => {
    const auth = SocketAuthSchema.safeParse(socket.handshake.auth)
    const { guest, previousConnectionId } = lobby.connect(socket.id, auth.data?.reconnectCredential)
    if (previousConnectionId) io.sockets.sockets.get(previousConnectionId)?.disconnect()
    socket.emit('session.state', guest)

    socket.on('command', (input, acknowledge) => {
      if (typeof acknowledge !== 'function') return
      const parsed = LobbyCommandSchema.safeParse(input)
      if (!parsed.success) {
        acknowledge({ ok: false, code: 'invalid-command', message: 'Check the information and try again.' })
        return
      }
      acknowledge(lobby.command(socket.id, parsed.data))
    })

    socket.on('disconnect', () => lobby.disconnect(socket.id))
  })

  io.httpServer.once('close', () => lobby.dispose())
}
