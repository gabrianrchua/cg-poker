import { DisplayNameSchema, MAX_DISPLAY_NAME_LENGTH, ROOM_CODE_LENGTH, RoomCodeSchema } from '@cg-poker/shared'
import type { FormEvent } from 'react'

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
      <button type="submit" disabled={disabled}>Continue as guest</button>
    </form>
  )
}

export function HomeScreen({ displayName, disabled, onCreate, onOpenRoom }: {
  displayName: string
  disabled: boolean
  onCreate: () => void
  onOpenRoom: (code: string) => void
}) {
  function openRoom(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const field = event.currentTarget.elements.namedItem('roomCode') as HTMLInputElement
    const code = RoomCodeSchema.safeParse(field.value)
    if (!code.success) {
      field.setCustomValidity('Enter the eight-character room code from your invite.')
      field.reportValidity()
      return
    }
    onOpenRoom(code.data)
  }

  return (
    <div className="panel-grid">
      <section className="panel">
        <h2>Create a room</h2>
        <p>Playing as {displayName}. Share an invite to bring friends to the table.</p>
        <button type="button" disabled={disabled} onClick={onCreate}>Create room</button>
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
