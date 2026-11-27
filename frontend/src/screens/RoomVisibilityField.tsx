import { RoomVisibilitySchema, type RoomVisibility } from '@cg-poker/shared'

export function RoomVisibilityField({ visibility, disabled, onChange }: {
  visibility: RoomVisibility
  disabled: boolean
  onChange: (visibility: RoomVisibility) => void
}) {
  return (
    <label className="visibility-field">
      Room visibility
      <select value={visibility} disabled={disabled} onChange={(event) => onChange(RoomVisibilitySchema.parse(event.currentTarget.value))}>
        <option value="private">Private</option>
        <option value="public">Public</option>
      </select>
    </label>
  )
}
