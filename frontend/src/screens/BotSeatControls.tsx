import type { LobbyCommandInput, RoomSnapshot } from '@cg-poker/shared'

import { roomSeatName } from './roomSeatName'

type ControlProps = {
  room: RoomSnapshot
  disabled: boolean
  onCommand: (command: LobbyCommandInput) => void
}

export function BotTakeoverControls({ room, disabled, onCommand }: ControlProps) {
  if (!room.canTakeOver) return null

  const request = room.takeovers.find(({ isMine }) => isMine)
  const bots = room.seats.filter((seat) => seat.kind === 'bot'
    && !room.takeovers.some(({ seatId }) => seatId === seat.seatId))
  if (!request && bots.length === 0) return null

  const target = room.seats.find(({ seatId }) => seatId === request?.seatId)
  return (
    <section className="panel" aria-labelledby="bot-takeover-heading">
      <h2 id="bot-takeover-heading">Take over a bot</h2>
      {request ? (
        <>
          <p role="status">You’ve reserved {target?.displayName ?? 'a bot seat'}. You’ll take over after this hand if the match continues and the seat has chips.</p>
          <button type="button" className="secondary" disabled={disabled}
            onClick={() => onCommand({ type: 'room.cancel-takeover', code: room.code })}>Cancel takeover</button>
        </>
      ) : (
        <>
          {room.stage === 'playing' && <p>Reserve a seat now to take over after this hand.</p>}
          <div className="actions">
            {bots.map(({ seatId, displayName }) => (
              <button key={seatId} type="button" className="secondary" disabled={disabled}
                onClick={() => onCommand({ type: 'room.takeover', code: room.code, seatId })}>
                {room.stage === 'playing' ? 'Reserve' : 'Take over'} {displayName}
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

export function BotReplacementControls({ room, disabled, onCommand }: ControlProps) {
  if (room.stage === 'finished') return null

  const disconnected = room.seats.filter((seat) => seat.reconnectUntil !== null)
  const { replacement } = room
  if (!replacement && (room.self.role !== 'player' || disconnected.length === 0)) return null

  const target = room.seats.find(({ seatId }) => seatId === replacement?.targetSeatId)
  const canReject = replacement && replacement.voter !== 'ineligible'
  const isProposer = room.self.role === 'player' && room.self.seatId === replacement?.proposerSeatId

  return (
    <section className="panel" aria-labelledby="bot-replacement-heading">
      <h2 id="bot-replacement-heading">Replace a disconnected player</h2>
      {replacement ? (
        <>
          <p role="status">Replace {target ? roomSeatName(room, target) : `Seat ${replacement.targetSeatId + 1}`} with a bot? {replacement.approvalCount} of {replacement.requiredApprovals} players approved.</p>
          {canReject && (
            <div className="actions">
              {replacement.voter === 'eligible' && (
                <button type="button" disabled={disabled} onClick={() => onCommand({
                  type: 'room.vote-replacement', code: room.code, proposalId: replacement.proposalId, vote: 'approve',
                })}>Approve replacement</button>
              )}
              <button type="button" className="secondary" disabled={disabled} onClick={() => onCommand({
                type: 'room.vote-replacement', code: room.code, proposalId: replacement.proposalId, vote: 'reject',
              })}>{isProposer ? 'Cancel proposal' : 'Reject replacement'}</button>
            </div>
          )}
        </>
      ) : (
        <>
          <p>All connected players must agree. The bot keeps the seat’s chips.</p>
          <div className="actions">
            {disconnected.map(({ seatId, displayName, reconnectUntil }) => reconnectUntil !== null && (
              <button key={seatId} type="button" className="secondary" disabled={disabled} onClick={() => onCommand({
                type: 'room.propose-replacement', code: room.code, seatId, reconnectUntil,
              })}>Replace {roomSeatName(room, { seatId, displayName })} with a bot</button>
            ))}
          </div>
        </>
      )}
    </section>
  )
}
