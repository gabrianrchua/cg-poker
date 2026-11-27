import {
  DEFAULT_MAX_PLAYERS, DisplayNameSchema, MAX_DISPLAY_NAME_LENGTH, ROOM_CODE_LENGTH, RoomCodeSchema,
  type PublicRoom, type RoomVisibility,
} from '@cg-poker/shared'
import { useState, type FormEvent } from 'react'

import { PlayerLimitField } from './PlayerLimitField'
import { RoomVisibilityField } from './RoomVisibilityField'

export function GuestNameForm({ disabled, onSubmit }: {
  disabled: boolean
  onSubmit: (name: string) => void
}) {
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const field = event.currentTarget.elements.namedItem('displayName') as HTMLInputElement
    const name = DisplayNameSchema.safeParse(field.value)
    if (!name.success) {
      field.setCustomValidity(name.error.issues[0]?.message ?? 'Enter a display name.')
      field.reportValidity()
      return
    }
    onSubmit(name.data)
  }

  return (
    <form className="panel form" onSubmit={submit}>
      <label htmlFor="guest-name">Display name</label>
      <input
        id="guest-name" name="displayName" autoComplete="nickname" required maxLength={MAX_DISPLAY_NAME_LENGTH}
        disabled={disabled} onChange={(event) => event.currentTarget.setCustomValidity('')}
      />
      <button type="submit" disabled={disabled}>Continue</button>
    </form>
  )
}

export function HomeScreen({ displayName, disabled, onCreate, onOpenRoom }: {
  displayName: string
  disabled: boolean
  onCreate: (visibility: RoomVisibility, maxPlayers: number) => void
  onOpenRoom: (code: string) => void
}) {
  const [visibility, setVisibility] = useState<RoomVisibility>('private')
  const [maxPlayers, setMaxPlayers] = useState(DEFAULT_MAX_PLAYERS)

  function openRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const field = event.currentTarget.elements.namedItem('roomCode') as HTMLInputElement
    const code = RoomCodeSchema.safeParse(field.value)
    if (!code.success) {
      field.setCustomValidity(code.error.issues[0]?.message ?? 'Enter the room code from your invite.')
      field.reportValidity()
      return
    }
    onOpenRoom(code.data)
  }

  return (
    <div className="panel-grid">
      <section className="panel">
        <h2>Create a room</h2>
        <p>Playing as {displayName}.</p>
        <RoomVisibilityField visibility={visibility} disabled={disabled} onChange={setVisibility} />
        <p className="muted">Public rooms list your display name and table here. Share a link or code for a private room.</p>
        <PlayerLimitField maxPlayers={maxPlayers} disabled={disabled} onChange={setMaxPlayers} />
        <button type="button" disabled={disabled} onClick={() => onCreate(visibility, maxPlayers)}>Create room</button>
      </section>
      <form className="panel form" onSubmit={openRoom}>
        <h2>Join or watch</h2>
        <label htmlFor="room-code-entry">Room code</label>
        <input
          id="room-code-entry" name="roomCode" className="code-input" required maxLength={ROOM_CODE_LENGTH}
          autoCapitalize="characters" autoComplete="off" spellCheck={false} disabled={disabled}
          onChange={(event) => event.currentTarget.setCustomValidity('')}
        />
        <button type="submit" disabled={disabled}>Open room</button>
      </form>
    </div>
  )
}

const stageLabels: Record<PublicRoom['stage'], string> = {
  waiting: 'Waiting for players',
  playing: 'Hand in progress',
  'between-hands': 'Between hands',
}

export function PublicRoomList({ rooms, disabled, onEnter }: {
  rooms: PublicRoom[] | null
  disabled: boolean
  onEnter: (code: string, role: 'player' | 'spectator') => void
}) {
  return (
    <section className="panel" aria-labelledby="public-rooms-heading">
      <h2 id="public-rooms-heading">Public rooms</h2>
      {!rooms?.length ? (
        <p role="status" className="muted">{rooms ? 'No public rooms right now.' : 'Waiting for the room list…'}</p>
      ) : (
        <ul className="table-list">
          {rooms.map(({ code, hostName, stage, playerCount, maxPlayers, openSeatCount, takeoverSeatCount }) => (
            <li key={code}>
              <div className="table-meta">
                <strong>{hostName}’s table</strong>
                <span className="room-code">{code}</span>
              </div>
              <p className="muted">{stageLabels[stage]} · {playerCount}/{maxPlayers} seats taken or reserved</p>
              {takeoverSeatCount > 0 && <p className="muted">{takeoverSeatCount === 1 ? 'A bot seat is' : `${takeoverSeatCount} bot seats are`} available for takeover</p>}
              <div className="actions">
                {openSeatCount > 0 && (
                  <button type="button" disabled={disabled} onClick={() => onEnter(code, 'player')}>
                    {stage === 'playing' ? 'Reserve seat' : 'Join'}
                  </button>
                )}
                <button type="button" className="secondary" disabled={disabled} onClick={() => onEnter(code, 'spectator')}>Watch</button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
