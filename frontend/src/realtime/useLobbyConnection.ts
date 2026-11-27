import {
  GuestIdentitySchema,
  LobbyAcknowledgementSchema,
  PublicRoomsSchema,
  RoomUpdateSchema,
  SocketAuthSchema,
  type ClientToServerEvents,
  type GuestIdentity,
  type LobbyAcknowledgement,
  type LobbyCommandInput,
  type PublicRoom,
  type RoomSnapshot,
  type ServerToClientEvents,
} from '@cg-poker/shared'
import { useCallback, useEffect, useRef, useState } from 'react'
import { io, type Socket } from 'socket.io-client'

import { createCommandId } from './commandId'

const CREDENTIAL_KEY = 'cg-poker.reconnectCredential.v1'
const COMMAND_TIMEOUT_MS = 5_000

function readCredential(): string | undefined {
  try {
    const reconnectCredential = window.localStorage.getItem(CREDENTIAL_KEY) ?? undefined
    return SocketAuthSchema.safeParse({ reconnectCredential }).data?.reconnectCredential
  } catch {
    return undefined
  }
}

function storeCredential(credential?: string): void {
  try {
    if (credential) window.localStorage.setItem(CREDENTIAL_KEY, credential)
    else window.localStorage.removeItem(CREDENTIAL_KEY)
  } catch {
    // The active connection still works if browser storage is unavailable.
  }
}

type ConnectionStatus = 'connecting' | 'online' | 'reconnecting' | 'disconnected'
type CommandResult = Extract<LobbyAcknowledgement, { ok: true }>['result']
type LobbySocket = Socket<ServerToClientEvents, ClientToServerEvents>

export function useLobbyConnection() {
  const socketRef = useRef<LobbySocket | null>(null)
  const [status, setStatus] = useState<ConnectionStatus>('connecting')
  const [guest, setGuest] = useState<GuestIdentity | null>(null)
  const [room, setRoom] = useState<RoomSnapshot | null>(null)
  const [publicRooms, setPublicRooms] = useState<PublicRoom[] | null>(null)

  useEffect(() => {
    const socket: LobbySocket = io({ autoConnect: false, auth: { reconnectCredential: readCredential() } })
    socketRef.current = socket
    let lastSequence = 0

    socket.on('session.state', (value) => {
      const session = GuestIdentitySchema.nullable().safeParse(value)
      if (!session.success) return

      setGuest(session.data)
      if (!session.data) {
        socket.auth = {}
        storeCredential()
      }
      // The server sends the current room, including a null room, before confirming a known session.
      if (!session.data || lastSequence === 0) setRoom(null)
      setStatus('online')
    })

    socket.on('room.snapshot', (value) => {
      const update = RoomUpdateSchema.safeParse(value)
      if (!update.success || update.data.sequence <= lastSequence) return
      lastSequence = update.data.sequence
      setRoom(update.data.room)
    })

    socket.on('lobby.rooms', (value) => {
      const rooms = PublicRoomsSchema.safeParse(value)
      if (rooms.success) setPublicRooms(rooms.data)
    })

    function handleConnectionLoss() {
      lastSequence = 0
      setPublicRooms(null)
      if (!socket.active) setRoom(null)
      setStatus(socket.active ? 'reconnecting' : 'disconnected')
    }
    socket.on('disconnect', handleConnectionLoss)
    socket.on('connect_error', handleConnectionLoss)
    socket.connect()

    return () => {
      socket.removeAllListeners()
      socket.disconnect()
      socketRef.current = null
    }
  }, [])

  const send = useCallback(async (input: LobbyCommandInput): Promise<CommandResult> => {
    const socket = socketRef.current
    if (!socket?.connected) throw new Error('The lobby is reconnecting. Try again when it is online.')

    let response: unknown
    try {
      response = await socket.timeout(COMMAND_TIMEOUT_MS).emitWithAck('command', { ...input, commandId: createCommandId() })
    } catch {
      throw new Error('The lobby did not respond. Check the current room state before trying again.')
    }

    const acknowledgement = LobbyAcknowledgementSchema.safeParse(response)
    if (!acknowledgement.success) throw new Error('The lobby sent an unexpected response.')
    if (!acknowledgement.data.ok) throw new Error(acknowledgement.data.message)

    const { result } = acknowledgement.data
    if (result.kind === 'session') {
      socket.auth = { reconnectCredential: result.reconnectCredential }
      storeCredential(result.reconnectCredential)
      setGuest(result.guest)
    }
    return result
  }, [])

  return { status, guest, room, publicRooms, send }
}
