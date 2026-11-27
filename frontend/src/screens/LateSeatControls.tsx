import { LAST_LATE_SEATING_HAND, type LobbyCommandInput, type RoomEntry, type RoomSnapshot } from '@cg-poker/shared'

const chips = new Intl.NumberFormat()

export function LateSeatDetails({ seating, playing }: { seating: NonNullable<RoomEntry['lateSeating']>; playing: boolean }) {
  const stack = chips.format(seating.startingStack)
  const closingHand = LAST_LATE_SEATING_HAND + 1
  switch (seating.status) {
    case 'open':
      return <p>{playing ? `Reserve a seat to join with ${stack} chips after this hand.`
        : `Join with ${stack} chips.`} Fresh seats are open until the first bust-out or the deal for hand {closingHand}.</p>
    case 'reserved':
      return <p role="status">Seat reserved. You’ll join with {stack} chips after this hand if fresh seats are still open.</p>
    case 'closed':
      return <p>Fresh seating is closed.</p>
    case 'full':
      return <p>All seats are taken or reserved.</p>
    case 'ineligible':
      return <p>Fresh seats are for guests who haven’t held a seat in this match.</p>
  }
}

export function LateSeatControls({ room, disabled, onCommand }: {
  room: RoomSnapshot
  disabled: boolean
  onCommand: (command: LobbyCommandInput) => void
}) {
  const seating = room.lateSeating
  if (!seating || room.stage === 'finished' || room.self.role !== 'spectator') return null
  const playing = room.stage === 'playing'

  return (
    <section className="panel" aria-labelledby="late-seat-heading">
      <h2 id="late-seat-heading">Join the match</h2>
      <LateSeatDetails seating={seating} playing={playing} />
      {seating.status === 'open' && (
        <button type="button" className="secondary" disabled={disabled}
          onClick={() => onCommand({ type: 'room.enter', code: room.code, role: 'player' })}>
          {playing ? 'Reserve open seat' : 'Take open seat'}
        </button>
      )}
      {seating.status === 'reserved' && (
        <button type="button" className="secondary" disabled={disabled}
          onClick={() => onCommand({ type: 'room.cancel-late-seat', code: room.code })}>Cancel seat reservation</button>
      )}
    </section>
  )
}
