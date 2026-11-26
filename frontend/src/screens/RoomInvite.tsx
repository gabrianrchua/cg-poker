import { useState } from 'react'

import { roomPath } from '../routes'

export function RoomInvite({ code }: { code: string }) {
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
