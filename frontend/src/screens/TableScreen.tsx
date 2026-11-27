import type {
  BettingAction, Card, LegalAction, LobbyCommandInput, PlayingTable, RoomSnapshot, SettledTable,
} from '@cg-poker/shared'
import { useRef, useState, type FormEvent } from 'react'

import { BotReplacementControls, BotTakeoverControls } from './BotSeatControls'
import { LateSeatControls } from './LateSeatControls'
import { RoomInvite } from './RoomInvite'
import { roomSeatName } from './roomSeatName'

const chips = new Intl.NumberFormat()
const suits = { clubs: '♣', diamonds: '♦', hearts: '♥', spades: '♠' } as const
const faceRanks: Partial<Record<Card['rank'], readonly [string, string]>> = {
  10: ['10', 'Ten'], 11: ['J', 'Jack'], 12: ['Q', 'Queen'], 13: ['K', 'King'], 14: ['A', 'Ace'],
}
const streets = { preflop: 'Preflop', flop: 'Flop', turn: 'Turn', river: 'River' } as const
const rankNames = {
  'high-card': 'High card',
  'one-pair': 'One pair',
  'two-pair': 'Two pair',
  'three-of-a-kind': 'Three of a kind',
  straight: 'Straight',
  flush: 'Flush',
  'full-house': 'Full house',
  'four-of-a-kind': 'Four of a kind',
  'straight-flush': 'Straight flush',
} as const
const exitLabels = { busted: 'Out of chips', left: 'Withdrew', timeout: 'Reconnect window expired' } as const
const matchEndMessages = { closed: 'The match ended without a winner.', 'bots-remaining': 'The session ended with only bots remaining.' } as const

function CardRow({ cards, slots = cards.length }: { cards: readonly Card[]; slots?: number }) {
  return (
    <div className="card-row">
      {Array.from({ length: slots }, (_, index) => {
        const card = cards[index]
        if (!card) return <span key={index} className="playing-card empty-card" aria-hidden="true" />
        const [face, name] = faceRanks[card.rank] ?? [String(card.rank), String(card.rank)]
        const red = card.suit === 'diamonds' || card.suit === 'hearts'
        return (
          <span key={index} className={red ? 'playing-card red-card' : 'playing-card'} role="img" aria-label={`${name} of ${card.suit}`}>
            <span aria-hidden="true">{face}</span>
            <span aria-hidden="true">{suits[card.suit]}</span>
          </span>
        )
      })}
    </div>
  )
}

function actionSummary(move: NonNullable<PlayingTable['lastAction']>): string {
  switch (move.action.kind) {
    case 'fold': return 'folded'
    case 'check': return 'checked'
    case 'call': return `called ${chips.format(move.chipsPaid)}`
    case 'bet': return `bet ${chips.format(move.action.to)}`
    case 'raise': return `raised to ${chips.format(move.action.to)}`
    case 'all-in': return `went all-in for ${chips.format(move.chipsPaid)} more`
  }
}

function BettingControls({ legalActions, bigBlind, disabled, onAction }: {
  legalActions: readonly LegalAction[]
  bigBlind: number
  disabled: boolean
  onAction: (action: BettingAction) => void
}) {
  const wager = legalActions.find((action) => 'minTo' in action)
  const wagerLabel = wager?.kind === 'bet' ? 'Bet' : 'Raise'
  const [amount, setAmount] = useState(wager ? String(wager.minTo) : '')

  function increaseAmount(increment: number) {
    if (!wager) return
    const input = Number(amount)
    const current = Number.isSafeInteger(input) ? Math.max(input, wager.minTo) : wager.minTo
    setAmount(String(Math.min(current + increment, wager.maxTo)))
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!wager || disabled) return
    const to = Number(amount)
    if (Number.isSafeInteger(to) && to >= wager.minTo && to <= wager.maxTo) {
      onAction({ kind: wager.kind, to })
    }
  }

  return (
    <>
      <div className="actions">
        {legalActions.map((action) => {
          if ('minTo' in action) return null
          const label = action.kind === 'call' ? `Call ${chips.format(action.chips)}`
            : action.kind === 'all-in' ? `All in · ${chips.format(action.to)} total`
              : action.kind === 'check' ? 'Check' : 'Fold'
          return (
            <button key={action.kind} type="button" disabled={disabled}
              className={action.kind === 'fold' || action.kind === 'all-in' ? 'secondary' : undefined}
              onClick={() => onAction({ kind: action.kind })}
            >{label}</button>
          )
        })}
      </div>
      {wager && (
        <form className="wager-form" onSubmit={submit}>
          <div className="actions wager-controls">
            <label>
              {wagerLabel} to
              <input name="wager" type="number" min={wager.minTo} max={wager.maxTo} step={1}
                value={amount} onChange={(event) => setAmount(event.currentTarget.value)}
                inputMode="numeric" aria-describedby="wager-range" disabled={disabled} required />
            </label>
            <button type="submit" className="secondary" disabled={disabled}>{wagerLabel}</button>
            <div className="actions" role="group" aria-label="Wager shortcuts">
              {[bigBlind, 5 * bigBlind].map((increment) => (
                <button key={increment} type="button" className="secondary" disabled={disabled || Number(amount) === wager.maxTo}
                  onClick={() => increaseAmount(increment)}>+{chips.format(increment)}</button>
              ))}
            </div>
          </div>
          <p id="wager-range" className="muted">{chips.format(wager.minTo)}–{chips.format(wager.maxTo)} chips total this round</p>
        </form>
      )}
    </>
  )
}

function HandResult({ table, name }: { table: SettledTable; name: (seatId: number) => string }) {
  return (
    <section className="panel" aria-labelledby="hand-result-heading">
      <h2 id="hand-result-heading">Hand result</h2>
      {table.result.kind === 'uncontested' ? <p>{name(table.result.winnerSeatId)} wins after everyone else folds.</p> : (
        <ul className="table-list showdown-list" aria-label="Revealed hands">
          {table.result.revealed.map(({ seatId, holeCards, category }) => (
            <li key={seatId}>
              <strong>{name(seatId)}</strong>
              <CardRow cards={holeCards} />
              <span className="muted">{rankNames[category]}</span>
            </li>
          ))}
        </ul>
      )}
      {table.pots.length > 0 && (
        <ul className="table-list payout-list" aria-label="Payouts">
          {table.pots.map((pot, index) => (
            <li key={index}>
              <strong>{index === 0 ? 'Main pot' : `Side pot ${index}`} · {chips.format(pot.chips)} chips</strong>
              {pot.awards.map((award) => <span key={award.seatId}>{name(award.seatId)} receives {chips.format(award.chips)}</span>)}
            </li>
          ))}
        </ul>
      )}
      {table.refund && <p className="muted">{chips.format(table.refund.chips)} uncalled chips returned to {name(table.refund.seatId)}.</p>}
    </section>
  )
}

export function TableScreen({ room, online, disabled, onCommand, onLeave }: {
  room: Exclude<RoomSnapshot, { stage: 'waiting' }>
  online: boolean
  disabled: boolean
  onCommand: (command: LobbyCommandInput) => void
  onLeave: () => void
}) {
  const turnStatus = useRef<HTMLParagraphElement>(null)
  const privateHand = useRef<HTMLElement>(null)
  const { table, self, settings } = room
  const turn = room.stage === 'playing' ? room.table.turn : null
  const own = self.role === 'player' ? self : null
  const acting = turn !== null && own?.seatId === turn.seatId
  const { buttonSeatId, smallBlindSeatId, bigBlindSeatId } = table.positions
  const awaitingTurn = turn && table.players.find((player) => player.seatId === turn.seatId && player.reconnectUntil !== null)
  const awaitingDeal = room.stage === 'between-hands' && !room.canDealNext
  const seats = new Map(room.seats.filter((seat) => seat.nextHandStack === null).map((seat) => [seat.seatId, seat]))

  function participantName(seatId: number) {
    const player = table.players.find((player) => player.seatId === seatId)
    return player ? roomSeatName(room, player) : `Seat ${seatId + 1}`
  }

  function act(action: BettingAction) {
    if (!turn || !acting || disabled) return
    // Sending a command disables the betting controls before the next snapshot arrives.
    const focused = document.activeElement
    if (focused && privateHand.current?.contains(focused)) {
      turnStatus.current?.focus({ preventScroll: !focused.matches(':focus-visible') })
    }
    onCommand({ type: 'table.act', code: room.code, handId: table.handId, turnId: turn.turnId, action })
  }

  function leave() {
    const message = room.stage === 'playing'
      ? 'Leave the table? The game will check or fold for you and retire your remaining chips after this hand.'
      : room.stage === 'between-hands' ? 'Leave the match and retire your chips?' : 'Leave this room?'
    if (!own || window.confirm(message)) onLeave()
  }

  return (
    <div className="poker-table">
      {room.stage === 'finished' && (
        <section className="panel notice" aria-labelledby="match-result-heading">
          <h2 id="match-result-heading">Match complete</h2>
          <p role="status">{room.outcome.kind === 'winner' ? `${roomSeatName(room, room.outcome)} wins the match!` : matchEndMessages[room.outcome.kind]}</p>
        </section>
      )}
      <section className="panel board-panel" aria-labelledby="board-heading">
        <div className="table-meta">
          <h1 id="board-heading">Hand {table.handId} <span className="muted">· {streets[table.street]}</span></h1>
          <span className="muted">Blinds {chips.format(settings.smallBlind)} / {chips.format(settings.bigBlind)}</span>
        </div>
        <div aria-label="Community cards" role="group">
          <CardRow cards={table.board} slots={5} />
        </div>
        <div className="table-meta">
          {room.stage === 'playing' && <strong>Pot · {chips.format(room.table.committedChips)} chips</strong>}
          <span className="muted">{room.spectatorCount} {room.spectatorCount === 1 ? 'spectator' : 'spectators'}{own ? '' : ' · You’re watching'}</span>
        </div>
        {online && (
          <p ref={turnStatus} role="status" tabIndex={-1}>{awaitingTurn ? `Waiting for ${roomSeatName(room, awaitingTurn)} to reconnect`
            : turn ? (acting ? 'Your turn' : `${participantName(turn.seatId)} to act`) : 'Hand complete'}</p>
        )}
        {table.lastAction && (
          <p className="muted">{roomSeatName(room, table.lastAction)} {actionSummary(table.lastAction)}{table.lastAction.automatic ? ' automatically' : ''}.</p>
        )}
      </section>
      {room.stage !== 'playing' && <HandResult table={room.table} name={participantName} />}
      <BotReplacementControls room={room} disabled={disabled} onCommand={onCommand} />
      <LateSeatControls room={room} disabled={disabled} onCommand={onCommand} />
      <BotTakeoverControls room={room} disabled={disabled} onCommand={onCommand} />
      {room.stage === 'between-hands' && (
        <section className="panel" aria-label="Next hand">
          {awaitingDeal && <p role="status">Waiting for disconnected players to reconnect before the next deal.</p>}
          {own ? (
            <button type="button" disabled={disabled || awaitingDeal}
              onClick={() => onCommand({ type: 'table.deal-next', code: room.code, handId: table.handId })}
            >Deal next hand</button>
          ) : !awaitingDeal && <p role="status">Waiting for the next hand.</p>}
        </section>
      )}
      {own?.holeCards && (
        <section ref={privateHand} className="panel private-hand" aria-labelledby="private-hand-heading">
          <div className="private-hand-title">
            <h2 id="private-hand-heading">Your cards</h2>
            {online && own.category && <span className="muted">{rankNames[own.category]}</span>}
          </div>
          <CardRow cards={online ? own.holeCards : []} slots={2} />
          {turn && acting && (
            <BettingControls key={`${table.handId}:${turn.turnId}`} legalActions={own.legalActions} bigBlind={settings.bigBlind}
              disabled={disabled} onAction={act} />
          )}
        </section>
      )}
      <section className="panel" aria-labelledby="table-players-heading">
        <h2 id="table-players-heading">Players</h2>
        <ul className="table-list table-seats">
          {table.players.map((player) => (
            <li key={player.seatId} className={player.folded ? 'folded-seat' : player.seatId === turn?.seatId ? 'acting-seat' : undefined}>
              <div className="table-meta">
                <strong>{roomSeatName(room, seats.get(player.seatId) ?? player)}{player.seatId === own?.seatId && !player.exitReason && <span className="muted"> (you)</span>}</strong>
                <strong>{chips.format(player.stack)} chips</strong>
              </div>
              <div className="seat-status muted">
                {(seats.get(player.seatId)?.kind ?? player.kind) === 'bot' && <span>Bot</span>}
                {room.takeovers.some(({ seatId }) => seatId === player.seatId) && <span>Takeover reserved</span>}
                {player.seatId === buttonSeatId && <span>Dealer</span>}
                {player.seatId === smallBlindSeatId && <span>Small blind</span>}
                {player.seatId === bigBlindSeatId && <span>Big blind</span>}
                {player.folded && <span>Folded</span>}
                {player.reconnectUntil !== null && <span>Disconnected</span>}
                {player.withdrawal && <span>Leaving after this hand</span>}
                {player.exitReason && <span>{exitLabels[player.exitReason]}</span>}
                {turn && player.stack === 0 && !player.folded && <span>All in</span>}
                {turn && turn.seatId === player.seatId && <span>To act</span>}
              </div>
              {turn && <span className="muted">{chips.format(player.committedThisStreet)} this round · {chips.format(player.committedThisHand)} in pot</span>}
            </li>
          ))}
          {room.seats.map(({ seatId, displayName, nextHandStack }) => nextHandStack !== null && (
            <li key={`new-${seatId}`}>
              <div className="table-meta">
                <strong>{roomSeatName(room, { seatId, displayName })}{seatId === own?.seatId && <span className="muted"> (you)</span>}</strong>
                <strong>{chips.format(nextHandStack)} chips</strong>
              </div>
              {room.stage === 'between-hands' && <span className="seat-status muted">Joins next hand</span>}
            </li>
          ))}
        </ul>
      </section>
      {room.match.lateEntries.length > 0 && (
        <section className="panel" aria-labelledby="late-entries-heading">
          <h2 id="late-entries-heading">Late arrivals</h2>
          <ul className="seat-list">
            {room.match.lateEntries.map((entry, index) => (
              <li key={index}>
                <strong>{entry.displayName}</strong>
                <span className="muted">Joined with {chips.format(entry.chips)} chips after hand {entry.afterHandId}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {room.match.exits.length > 0 && (
        <section className="panel" aria-labelledby="match-exits-heading">
          <h2 id="match-exits-heading">Departures</h2>
          <ul className="seat-list">
            {room.match.exits.map((exit, index) => (
              <li key={index}>
                <strong>{exit.displayName}</strong>
                <span className="muted">{exitLabels[exit.reason]}{exit.retiredChips > 0 ? ` · ${chips.format(exit.retiredChips)} chips retired` : ''}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <RoomInvite key={room.code} room={room} disabled={disabled} onCommand={onCommand} />
      <button type="button" className="text-button" disabled={disabled} onClick={leave}>Leave room</button>
    </div>
  )
}
