import {
  LobbyCommandSchema,
  SocketAuthSchema,
  type ClientToServerEvents,
  type PublicRoom,
  type ServerToClientEvents,
} from '@cg-poker/shared'
import type { Server } from 'socket.io'

import type { Card } from '../game-engine/index.js'
import { LobbyService } from '../room-service/service.js'

const PUBLIC_DIRECTORY = 'lobby:directory'

export function registerLobby(io: Server<ClientToServerEvents, ServerToClientEvents>, dealDeck?: () => readonly Card[]): void {
  let sequence = 0
  const publicRooms = new Map<string, PublicRoom>()
  const lobby = new LobbyService((connectionId, snapshot) => {
    const socket = io.sockets.sockets.get(connectionId)
    if (!socket) return
    if (snapshot && socket.rooms.has(PUBLIC_DIRECTORY)) void socket.leave(PUBLIC_DIRECTORY)
    socket.emit('room.snapshot', { sequence: ++sequence, room: snapshot })
  }, {
    dealDeck,
    onPublicRoomChange(code, summary) {
      if (summary) {
        if (JSON.stringify(publicRooms.get(code)) === JSON.stringify(summary)) return
        publicRooms.set(code, summary)
      } else if (!publicRooms.delete(code)) return

      io.to(PUBLIC_DIRECTORY).emit('lobby.rooms', [...publicRooms.values()])
    },
  })

  io.on('connection', (socket) => {
    const auth = SocketAuthSchema.safeParse(socket.handshake.auth)
    const { guest, previousConnectionId } = lobby.connect(socket.id, auth.data?.reconnectCredential)
    if (previousConnectionId) io.sockets.sockets.get(previousConnectionId)?.disconnect()
    socket.emit('session.state', guest)

    socket.on('lobby.subscribe', (acknowledge) => {
      if (typeof acknowledge !== 'function') return
      if (lobby.isInRoom(socket.id)) {
        acknowledge(null)
        return
      }
      void socket.join(PUBLIC_DIRECTORY)
      acknowledge([...publicRooms.values()])
    })
    socket.on('lobby.unsubscribe', () => { void socket.leave(PUBLIC_DIRECTORY) })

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
