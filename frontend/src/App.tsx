import type { LobbyCommandInput, RoomEntry } from '@cg-poker/shared'
import { useCallback, useEffect, useState } from 'react'

import { useLobbyConnection } from './realtime/useLobbyConnection'
import { readRoute, roomPath } from './routes'
import { HandRankHelp } from './screens/HandRankHelp'
import { GuestNameForm, HomeScreen, PublicRoomList } from './screens/HomeScreen'
import { LobbyScreen } from './screens/LobbyScreen'
import { RoomEntryScreen } from './screens/RoomEntryScreen'
import { TableScreen } from './screens/TableScreen'

export function App() {
  const [path, setPath] = useState(window.location.pathname)
  const route = readRoute(path)
  const { status, guest, room, publicRooms, send } = useLobbyConnection(route.kind === 'home')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const online = status === 'online'
  const disabled = !online || busy
  const currentCode = room?.code
  const isHome = !room && route.kind === 'home'

  useEffect(() => {
    function updatePath() {
      setPath(window.location.pathname)
      setError(null)
    }
    window.addEventListener('popstate', updatePath)
    return () => window.removeEventListener('popstate', updatePath)
  }, [])

  const navigate = useCallback((next: string, replace = false) => {
    if (window.location.pathname !== next) {
      if (replace) window.history.replaceState(null, '', next)
      else window.history.pushState(null, '', next)
      setPath(next)
    }
    setError(null)
  }, [])

  useEffect(() => {
    if (currentCode && path !== roomPath(currentCode)) navigate(roomPath(currentCode), true)
  }, [currentCode, path, navigate])

  const command = useCallback(async (input: LobbyCommandInput): Promise<boolean> => {
    setBusy(true)
    setError(null)
    try {
      await send(input)
      return true
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The room request failed.')
      return false
    } finally {
      setBusy(false)
    }
  }, [send])

  const inspectRoom = useCallback(async (code: string): Promise<RoomEntry> => {
    const result = await send({ type: 'room.inspect', code })
    if (result.kind !== 'room-entry') throw new Error('The lobby did not return an invite.')
    return result.entry
  }, [send])

  function leaveRoom() {
    if (!room) return
    void command({ type: 'room.leave', code: room.code, expectedRole: room.self.role }).then((left) => { if (left) navigate('/', true) })
  }

  return (
    <main className="shell">
      <header className="app-header">
        {room ? <p className="brand">CG Poker</p> : (
          <h1 className={isHome ? 'home-title' : undefined}>
            {isHome && <img src="/brand-options/pocket-cards.svg" alt="" width={48} height={48} />}
            CG Poker
          </h1>
        )}
        <HandRankHelp />
      </header>
      {room?.stage === 'waiting' && <h1>Waiting room</h1>}
      {isHome && <p className="intro">Play no-limit Texas Hold’em with friends or bots using virtual chips.</p>}
      {!online && (
        <p role="status" className="notice">{status === 'connecting'
          ? 'Connecting to the lobby…'
          : status === 'reconnecting'
            ? 'Connection lost. Reconnecting…'
            : 'This tab was disconnected. Reload to reconnect.'}</p>
      )}
      {error && (room || route.kind !== 'room' || !guest) && <p role="alert" className="notice">{error}</p>}
      {room ? (
        room.stage === 'waiting'
          ? <LobbyScreen room={room} online={online} disabled={disabled} onCommand={command} onLeave={leaveRoom} />
          : <TableScreen room={room} online={online} disabled={disabled}
              onCommand={(input) => void command(input)} onLeave={leaveRoom} />
      ) : route.kind === 'invalid' ? (
        <p className="notice">This room link is invalid. <a href="/">Back to rooms</a></p>
      ) : !guest ? (
        <>
          {route.kind === 'room' && <p className="intro">Enter your name to join or watch room {route.code}.</p>}
          <GuestNameForm disabled={disabled} onSubmit={(displayName) => void command({ type: 'session.bootstrap', displayName })} />
        </>
      ) : route.kind === 'room' ? (
        <RoomEntryScreen
          key={route.code} code={route.code} online={online} disabled={disabled} commandError={error} onInspect={inspectRoom}
          onEnter={(role) => command({ type: 'room.enter', code: route.code, role })}
          onTakeover={(seatId) => command({ type: 'room.takeover', code: route.code, seatId })}
          onClearError={() => setError(null)}
        />
      ) : (
        <>
          <HomeScreen
            displayName={guest.displayName} disabled={disabled}
            onCreate={(visibility, maxPlayers) => void command({ type: 'room.create', visibility, maxPlayers })}
            onOpenRoom={(code) => navigate(roomPath(code))}
          />
          <PublicRoomList
            rooms={publicRooms} disabled={disabled}
            onEnter={(code, role) => void command({ type: 'room.enter', code, role, publicOnly: true })}
          />
        </>
      )}
    </main>
  )
}
