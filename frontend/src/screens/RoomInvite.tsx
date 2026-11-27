import type { LobbyCommandInput, RoomSnapshot } from '@cg-poker/shared'
import { useState } from 'react'

import { roomPath } from '../routes'
import { RoomVisibilityField } from './RoomVisibilityField'

export function RoomInvite({ room, disabled, onCommand }: {
  room: RoomSnapshot
  disabled: boolean
  onCommand: (command: LobbyCommandInput) => void
}) {
  const { code, self, visibility } = room
  const canChangeVisibility = room.stage !== 'finished' && self.role === 'player'
    && room.seats.some((seat) => seat.seatId === self.seatId && seat.host)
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
      <div className="actions">
        {canChangeVisibility ? (
          <RoomVisibilityField visibility={visibility} disabled={disabled}
            onChange={(next) => onCommand({ type: 'room.set-visibility', code, visibility: next })} />
        ) : <span className="muted">{visibility === 'private' ? 'Private room' : room.stage === 'finished' ? 'Public listing ended' : 'Public room'}</span>}
        <button type="button" className="secondary" disabled={disabled} onClick={() => void copy()}>Copy invite link</button>
      </div>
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
