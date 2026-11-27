import {
  MAX_STARTING_STACK, MIN_PLAYERS, MatchSettingsSchema,
  type LobbyCommandInput, type MatchSettings, type RoomSnapshot,
} from '@cg-poker/shared'
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'

import { BotReplacementControls, BotTakeoverControls } from './BotSeatControls'
import { PlayerLimitField } from './PlayerLimitField'
import { RoomInvite } from './RoomInvite'
import { roomSeatName } from './roomSeatName'

const chips = new Intl.NumberFormat()

const settingsFormId = 'match-settings-form'
const settingsSaveDelayMs = 400
const settingsFields = [
  { name: 'startingStack', label: 'Starting stack', min: 2 },
  { name: 'smallBlind', label: 'Small blind', min: 1 },
  { name: 'bigBlind', label: 'Big blind', min: 2 },
] as const

type SettingsDraft = Record<keyof MatchSettings, string>

function SettingsForm({ code, lobbyVersion, settings, online, disabled, onCommand }: {
  code: string
  lobbyVersion: number
  settings: MatchSettings
  online: boolean
  disabled: boolean
  onCommand: (command: LobbyCommandInput) => void
}) {
  const [draft, setDraft] = useState<SettingsDraft>(() => ({
    startingStack: String(settings.startingStack),
    smallBlind: String(settings.smallBlind),
    bigBlind: String(settings.bigBlind),
  }))
  const [error, setError] = useState<string | null>(null)
  const saveTimer = useRef<number | undefined>(undefined)
  const lastAutosave = useRef<{ draft: SettingsDraft; lobbyVersion: number } | null>(null)
  const parsed = useMemo(() => MatchSettingsSchema.safeParse({
    startingStack: Number(draft.startingStack),
    smallBlind: Number(draft.smallBlind),
    bigBlind: Number(draft.bigBlind),
  }), [draft])
  const saved = parsed.success && settingsFields.every(({ name }) => parsed.data[name] === settings[name])

  const save = useCallback((ready: boolean) => {
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? 'Check the starting stack and blinds.')
      return
    }
    setError(null)
    if (ready) {
      onCommand({ type: 'room.ready', code, lobbyVersion, ready: true, settings: parsed.data })
    } else if (!saved) {
      onCommand({ type: 'room.settings', code, lobbyVersion, settings: parsed.data })
    }
  }, [code, lobbyVersion, onCommand, parsed, saved])

  useEffect(() => {
    if (!online) lastAutosave.current = null
    if (disabled || saved || (lastAutosave.current?.draft === draft && lastAutosave.current.lobbyVersion === lobbyVersion)) return

    const timer = window.setTimeout(() => {
      lastAutosave.current = { draft, lobbyVersion }
      save(false)
    }, settingsSaveDelayMs)
    saveTimer.current = timer
    return () => window.clearTimeout(timer)
  }, [disabled, draft, lobbyVersion, online, save, saved])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled) return
    window.clearTimeout(saveTimer.current)
    const { submitter } = event.nativeEvent as SubmitEvent
    save(submitter?.getAttribute('value') === 'ready')
  }

  return (
    <form id={settingsFormId} className="form" onSubmit={submit}>
      <div className="settings-fields">
        {settingsFields.map(({ name, label, min }) => (
          <label key={name}>{label}
            <input name={name} type="number" min={min} max={MAX_STARTING_STACK} required value={draft[name]} disabled={!online}
              onChange={(event) => {
                window.clearTimeout(saveTimer.current)
                const { value } = event.currentTarget
                setDraft((previous) => ({ ...previous, [name]: value }))
                setError(null)
              }} />
          </label>
        ))}
      </div>
      {error && <p role="alert" className="notice">{error}</p>}
      {/* Enter in a settings field saves the draft without activating the ready button. */}
      <button type="submit" hidden>Save settings</button>
    </form>
  )
}

export function LobbyScreen({ room, online, disabled, onCommand, onLeave }: {
  room: Extract<RoomSnapshot, { stage: 'waiting' }>
  online: boolean
  disabled: boolean
  onCommand: (command: LobbyCommandInput) => void
  onLeave: () => void
}) {
  const ownSeatId = room.self.role === 'player' ? room.self.seatId : null
  const ownSeat = room.seats.find((seat) => seat.seatId === ownSeatId)
  const isHost = ownSeat?.host === true
  const { startingStack, smallBlind, bigBlind } = room.settings
  const lobbyTarget = { code: room.code, lobbyVersion: room.lobbyVersion }
  const humanCount = room.seats.filter((seat) => seat.kind === 'human').length

  function leave() {
    if (ownSeat && !window.confirm('Leave this room and give up your seat?')) return
    onLeave()
  }

  return (
    <div className="lobby">
      <RoomInvite key={room.code} room={room} disabled={disabled} onCommand={onCommand} />
      <div className="panel-grid">
        <section className="panel" aria-labelledby="seats-heading">
          <h2 id="seats-heading">Players <span className="muted">{room.seats.length}/{room.maxPlayers}</span></h2>
          <ul className="seat-list">
            {room.seats.map((seat) => (
              <li key={seat.seatId}>
                <span className="seat-name">
                  <strong>{roomSeatName(room, seat)}</strong>
                  {seat.seatId === ownSeatId && <span className="muted"> (you)</span>}
                  {seat.host && <span className="muted"> · Host</span>}
                </span>
                {seat.kind === 'bot' ? (
                  isHost ? <button type="button" className="text-button" disabled={disabled} aria-label={`Remove ${roomSeatName(room, seat)}`}
                    onClick={() => onCommand({ type: 'room.remove-bot', ...lobbyTarget, seatId: seat.seatId })}>Remove</button>
                    : <span className="muted">Bot · Ready</span>
                ) : <span className="muted">{seat.connected ? (seat.ready ? 'Ready' : 'Not ready') : 'Disconnected'}</span>}
              </li>
            ))}
          </ul>
          {isHost && (
            <button type="button" className="secondary" disabled={disabled || room.seats.length >= room.maxPlayers}
              onClick={() => onCommand({ type: 'room.add-bot', ...lobbyTarget })}>Add bot</button>
          )}
          <p>{room.spectatorCount} {room.spectatorCount === 1 ? 'spectator' : 'spectators'}</p>
        </section>
        <section className="panel" aria-labelledby="settings-heading">
          <h2 id="settings-heading">Match settings</h2>
          {isHost ? (
            <>
              <PlayerLimitField maxPlayers={room.maxPlayers} minPlayers={Math.max(MIN_PLAYERS, humanCount)} disabled={disabled}
                onChange={(maxPlayers) => onCommand({ type: 'room.set-max-players', ...lobbyTarget, maxPlayers })} />
              {humanCount < room.seats.length && room.seats.length > MIN_PLAYERS && (
                <p className="muted">Lowering the limit removes extra bots.</p>
              )}
              <SettingsForm key={room.code} {...lobbyTarget} settings={room.settings} online={online} disabled={disabled} onCommand={onCommand} />
            </>
          ) : (
            <dl className="settings-summary">
              <div><dt>Starting chips per player</dt><dd>{chips.format(startingStack)}</dd></div>
              <div><dt>Fixed blinds</dt><dd>{chips.format(smallBlind)} / {chips.format(bigBlind)}</dd></div>
            </dl>
          )}
        </section>
      </div>
      <BotReplacementControls room={room} disabled={disabled} onCommand={onCommand} />
      <BotTakeoverControls room={room} disabled={disabled} onCommand={onCommand} />
      <section className="panel" aria-label="Lobby controls">
        {ownSeat && (
          <>
            <p>{room.seats.length < MIN_PLAYERS
              ? 'Invite another player or add a bot to start.'
              : 'The first hand starts automatically once every human player is connected and ready.'}</p>
            <div className="actions">
              {isHost && !ownSeat.ready ? (
                <button type="submit" form={settingsFormId} value="ready" disabled={disabled}>Confirm settings and ready up</button>
              ) : (
                <button type="button" disabled={disabled} onClick={() => onCommand({ type: 'room.ready', ...lobbyTarget, ready: !ownSeat.ready })}>
                  {ownSeat.ready ? 'Mark not ready' : 'Ready up'}
                </button>
              )}
            </div>
          </>
        )}
        {!ownSeat && (
          <>
            <p>You’re watching this room.</p>
            {room.seats.length < room.maxPlayers && (
              <button type="button" disabled={disabled} onClick={() => onCommand({ type: 'room.enter', code: room.code, role: 'player' })}>Take a seat</button>
            )}
          </>
        )}
        <button type="button" className="text-button" disabled={disabled} onClick={leave}>Leave room</button>
      </section>
    </div>
  )
}
