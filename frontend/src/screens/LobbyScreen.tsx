import {
  MAX_PLAYERS, MAX_STARTING_STACK, MIN_PLAYERS, MatchSettingsSchema,
  type LobbyCommandInput, type MatchSettings, type RoomSnapshot,
} from '@cg-poker/shared'
import { useState, type FormEvent } from 'react'

import { roomPath } from '../routes'

const chips = new Intl.NumberFormat()

function Invite({ code }: { code: string }) {
  const [copyStatus, setCopyStatus] = useState<'copied' | 'manual' | null>(null)
  const url = new URL(roomPath(code), window.location.origin).href

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopyStatus('copied')
    } catch {
      setCopyStatus('manual')
    }
  }

  return (
    <section className="panel invite" aria-label="Room invite">
      <div>
        <span className="muted">Room code</span>
        <strong className="room-code">{code}</strong>
      </div>
      <button type="button" className="secondary" onClick={() => void copy()}>Copy invite link</button>
      {copyStatus === 'copied' && <span role="status">Invite link copied.</span>}
      {copyStatus === 'manual' && (
        <label className="form invite-link">
          Copy this invite link
          <input readOnly value={url} onFocus={(event) => event.currentTarget.select()} />
        </label>
      )}
    </section>
  )
}

function SettingsForm({ settings, disabled, onSave }: {
  settings: MatchSettings
  disabled: boolean
  onSave: (settings: MatchSettings) => void
}) {
  const [error, setError] = useState<string | null>(null)

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const parsed = MatchSettingsSchema.safeParse({
      startingStack: Number(form.get('startingStack')),
      smallBlind: Number(form.get('smallBlind')),
      bigBlind: Number(form.get('bigBlind')),
    })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the starting stack and blinds.')
      return
    }
    setError(null)
    onSave(parsed.data)
  }

  return (
    <form className="form" onSubmit={save}>
      <div className="settings-fields">
        <label>Starting stack<input name="startingStack" type="number" min={2} max={MAX_STARTING_STACK} required defaultValue={settings.startingStack} disabled={disabled} /></label>
        <label>Small blind<input name="smallBlind" type="number" min={1} max={MAX_STARTING_STACK} required defaultValue={settings.smallBlind} disabled={disabled} /></label>
        <label>Big blind<input name="bigBlind" type="number" min={2} max={MAX_STARTING_STACK} required defaultValue={settings.bigBlind} disabled={disabled} /></label>
      </div>
      {error && <p role="alert" className="notice">{error}</p>}
      <button type="submit" className="secondary" disabled={disabled}>Save settings</button>
    </form>
  )
}

export function LobbyScreen({ room, disabled, onCommand, onLeave }: {
  room: RoomSnapshot
  disabled: boolean
  onCommand: (command: LobbyCommandInput) => void
  onLeave: () => void
}) {
  const ownSeatId = room.self.role === 'player' ? room.self.seatId : null
  const ownSeat = room.seats.find((seat) => seat.seatId === ownSeatId)
  const isHost = ownSeat?.host === true
  const waiting = room.stage === 'waiting'
  const canStart = room.self.role === 'player' && room.self.canStart
  const { startingStack, smallBlind, bigBlind } = room.settings
  const lobbyTarget = { code: room.code, lobbyVersion: room.lobbyVersion }

  function leave() {
    if (ownSeat && !window.confirm('Leave this room and give up your seat?')) return
    onLeave()
  }

  return (
    <div className="lobby">
      <Invite key={room.code} code={room.code} />
      {!waiting && <p role="status" className="notice">Seats are locked. Dealing and betting are in development.</p>}
      <div className="panel-grid">
        <section className="panel" aria-labelledby="seats-heading">
          <h2 id="seats-heading">Players <span className="muted">{room.seats.length}/{MAX_PLAYERS}</span></h2>
          <ul className="seat-list">
            {room.seats.map((seat) => (
              <li key={seat.seatId}>
                <span className="seat-name">
                  <strong>{seat.displayName}</strong>
                  {seat.seatId === ownSeatId && <span className="muted"> (you)</span>}
                  {seat.host && <span className="muted"> · Host</span>}
                </span>
                <span className="muted">{seat.connected ? (seat.ready ? 'Ready' : 'Not ready') : 'Disconnected'}</span>
              </li>
            ))}
          </ul>
          <p>{room.spectatorCount} {room.spectatorCount === 1 ? 'spectator' : 'spectators'}</p>
        </section>
        <section className="panel" aria-labelledby="settings-heading">
          <h2 id="settings-heading">Match settings</h2>
          <dl className="settings-summary">
            <div><dt>Starting chips per player</dt><dd>{chips.format(startingStack)}</dd></div>
            <div><dt>Fixed blinds</dt><dd>{chips.format(smallBlind)} / {chips.format(bigBlind)}</dd></div>
          </dl>
          {isHost && waiting && (
            <SettingsForm
              key={`${startingStack}:${smallBlind}:${bigBlind}`}
              settings={room.settings} disabled={disabled}
              onSave={(settings) => onCommand({ type: 'room.settings', ...lobbyTarget, settings })}
            />
          )}
        </section>
      </div>
      <section className="panel" aria-label="Lobby controls">
        {waiting && ownSeat && (
          <>
            <p>{room.seats.length < MIN_PLAYERS
              ? 'Invite at least one more player to start.'
              : 'Everyone must confirm the current settings before the host can lock seats.'}</p>
            <div className="actions">
              <button type="button" disabled={disabled} onClick={() => onCommand({ type: 'room.ready', ...lobbyTarget, ready: !ownSeat.ready })}>
                {ownSeat.ready ? 'Mark not ready' : 'Confirm settings and ready up'}
              </button>
              {isHost && <button type="button" className="secondary" disabled={disabled || !canStart} onClick={() => onCommand({ type: 'room.start', ...lobbyTarget })}>Lock seats</button>}
            </div>
          </>
        )}
        {!ownSeat && (
          <>
            <p>You’re watching this room.</p>
            {waiting && room.seats.length < MAX_PLAYERS && (
              <button type="button" disabled={disabled} onClick={() => onCommand({ type: 'room.enter', code: room.code, role: 'player' })}>Take a seat</button>
            )}
          </>
        )}
        <button type="button" className="text-button" disabled={disabled} onClick={leave}>Leave room</button>
      </section>
    </div>
  )
}
