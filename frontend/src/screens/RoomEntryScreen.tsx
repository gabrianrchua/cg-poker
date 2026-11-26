import { MAX_PLAYERS, type RoomEntry } from '@cg-poker/shared'
import { useEffect, useState } from 'react'

type Lookup = { entry: RoomEntry } | { error: string }

export function RoomEntryScreen({ code, online, disabled, onInspect, onEnter }: {
  code: string
  online: boolean
  disabled: boolean
  onInspect: (code: string) => Promise<RoomEntry>
  onEnter: (role: 'player' | 'spectator') => void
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

  if (!lookup) return <p role="status">Looking for room {code}…</p>

  function checkAgain() {
    setAttempt((number) => number + 1)
  }

  if ('error' in lookup) {
    return (
      <section className="panel">
        <p role="alert">{lookup.error}</p>
        <div className="actions">
          <button type="button" className="secondary" disabled={disabled} onClick={checkAgain}>Check again</button>
          <a href="/">Back to rooms</a>
        </div>
      </section>
    )
  }

  const { entry } = lookup
  const full = entry.playerCount >= MAX_PLAYERS
  const locked = entry.stage !== 'waiting'
  return (
    <section className="panel">
      <h2>Room <span className="room-code">{entry.code}</span></h2>
      <p>{entry.playerCount} of {MAX_PLAYERS} seats filled.</p>
      {locked ? <p>Seating is closed. You can still watch.</p> : full && <p>All seats are taken. You can still watch.</p>}
      <div className="actions">
        <button type="button" disabled={disabled || full || locked} onClick={() => onEnter('player')}>Join as player</button>
        <button type="button" className="secondary" disabled={disabled} onClick={() => onEnter('spectator')}>Watch</button>
        {full && !locked && <button type="button" className="secondary" disabled={disabled} onClick={checkAgain}>Check again</button>}
      </div>
    </section>
  )
}
