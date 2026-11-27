import { MAX_PLAYERS, MIN_PLAYERS } from '@cg-poker/shared'

export function PlayerLimitField({ maxPlayers, minPlayers = MIN_PLAYERS, disabled, onChange }: {
  maxPlayers: number
  minPlayers?: number
  disabled: boolean
  onChange: (maxPlayers: number) => void
}) {
  const options = Array.from({ length: MAX_PLAYERS - minPlayers + 1 }, (_, index) => minPlayers + index)
  return (
    <label className="select-field">
      Max players
      <select value={maxPlayers} disabled={disabled} onChange={(event) => onChange(Number(event.currentTarget.value))}>
        {options.map((count) => <option key={count} value={count}>{count}</option>)}
      </select>
    </label>
  )
}
