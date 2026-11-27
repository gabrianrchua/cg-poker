import { MAX_PLAYERS, type RoomEntry } from '@cg-poker/shared'
import { useEffect, useState } from 'react'

import { LateSeatDetails } from './LateSeatControls'
import { roomSeatName } from './roomSeatName'

type Lookup = { entry: RoomEntry } | { error: string }

export function RoomEntryScreen({ code, online, disabled, commandError, onInspect, onEnter, onTakeover, onClearError }: {
  code: string
  online: boolean
  disabled: boolean
  commandError: string | null
  onInspect: (code: string) => Promise<RoomEntry>
  onEnter: (role: 'player' | 'spectator') => Promise<boolean>
  onTakeover: (seatId: number) => Promise<boolean>
  onClearError: () => void
}) {
  const [lookup, setLookup] = useState<Lookup | null>(null)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!online) return
    let ignore = false
    setLookup(null)
    void onInspect(code).then(
      (entry) => { if (!ignore) setLookup({ entry }) },
      (error: Error) => { if (!ignore) setLookup({ error: error.message }) },
    )
    return () => { ignore = true }
  }, [code, online, onInspect, attempt])

  function refresh() {
    setLookup(null)
    setAttempt((number) => number + 1)
  }

  function checkAgain() {
    onClearError()
    refresh()
  }

  async function refreshOnRejection(request: Promise<boolean>) {
    if (!await request) refresh()
  }

  const entry = lookup && 'entry' in lookup ? lookup.entry : null
  const lookupError = lookup && 'error' in lookup ? lookup.error : null
  const error = lookupError ?? commandError
  const full = entry !== null && entry.playerCount >= MAX_PLAYERS
  const waiting = entry?.stage === 'waiting'
  const playing = entry?.stage === 'playing'
  const canJoin = waiting ? !full : entry?.lateSeating?.status === 'open'
  return (
    <section className="panel">
      <h2>Room <span className="room-code">{code}</span></h2>
      {!lookup && <p role="status">Checking room availability…</p>}
      {error && <p role="alert" className="notice">{error}</p>}
      {entry && (
        <>
          <p>{entry.playerCount} of {MAX_PLAYERS} seats {waiting ? 'filled' : 'taken or reserved'}.</p>
          {entry.seats.length > 0 && (
            <ul className="seat-list" role="list" aria-label="Players">
              {entry.seats.map((seat) => (
                <li key={seat.seatId}>
                  <strong>{roomSeatName(entry, seat)}</strong>
                  {seat.kind === 'bot' && <span className="muted">Bot</span>}
                </li>
              ))}
            </ul>
          )}
          {waiting && full && entry.takeoverSeats.length === 0 && <p>All seats are taken. You can still watch.</p>}
          {entry.lateSeating && <LateSeatDetails seating={entry.lateSeating} playing={playing} />}
        </>
      )}
      <div className="actions">
        {entry && (
          <>
            <button type="button" disabled={disabled || !canJoin} onClick={() => void refreshOnRejection(onEnter('player'))}>
              {playing && canJoin ? 'Reserve open seat' : 'Join as player'}
            </button>
            <button type="button" className="secondary" disabled={disabled} onClick={() => void refreshOnRejection(onEnter('spectator'))}>Watch</button>
          </>
        )}
        <button type="button" className="secondary" disabled={disabled || !lookup} onClick={checkAgain}>
          Check again
        </button>
        {lookupError && <a href="/">Back to rooms</a>}
      </div>
      {entry && entry.takeoverSeats.length > 0 && (
        <>
          {entry.stage === 'playing' && <p>Reserve a bot to take over after this hand.</p>}
          <div className="actions">
            {entry.takeoverSeats.map(({ seatId, displayName }) => (
              <button key={seatId} type="button" className="secondary" disabled={disabled} onClick={() => void refreshOnRejection(onTakeover(seatId))}>
                {entry.stage === 'playing' ? 'Reserve' : 'Take over'} {displayName}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
