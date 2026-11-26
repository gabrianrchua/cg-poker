import type {
  BettingAction, Card, LegalAction, LobbyCommandInput, PlayingTable, RoomSnapshot, SettledTable,
} from '@cg-poker/shared'
import type { FormEvent } from 'react'

import { RoomInvite } from './RoomInvite'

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

function BettingControls({ legalActions, disabled, onAction }: {
  legalActions: readonly LegalAction[]
  disabled: boolean
  onAction: (action: BettingAction) => void
}) {
  const wager = legalActions.find((action) => 'minTo' in action)
  const wagerLabel = wager?.kind === 'bet' ? 'Bet' : 'Raise'

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!wager || disabled) return
    const to = Number(new FormData(event.currentTarget).get('wager'))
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
          <label>
            {wagerLabel} to
            <input name="wager" type="number" min={wager.minTo} max={wager.maxTo} step={1}
              defaultValue={wager.minTo} inputMode="numeric" aria-describedby="wager-range" disabled={disabled} required />
          </label>
          <button type="submit" className="secondary" disabled={disabled}>{wagerLabel}</button>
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

export function TableScreen({ room, disabled, onCommand, onLeave }: {
  room: Exclude<RoomSnapshot, { stage: 'waiting' }>
  disabled: boolean
  onCommand: (command: LobbyCommandInput) => void
  onLeave: () => void
}) {
  const { table, self, settings } = room
  const turn = room.stage === 'playing' ? room.table.turn : null
  const own = self.role === 'player' ? self : null
  const acting = turn !== null && own?.seatId === turn.seatId
  const { buttonSeatId, smallBlindSeatId, bigBlindSeatId } = table.positions
  const name = (seatId: number) => table.players.find((player) => player.seatId === seatId)?.displayName ?? `Seat ${seatId + 1}`

  function act(action: BettingAction) {
    if (!turn || !acting || disabled) return
    onCommand({ type: 'table.act', code: room.code, handId: table.handId, turnId: turn.turnId, action })
  }

  function leave() {
    if (!own || window.confirm('Leave this room and give up your seat?')) onLeave()
  }

  return (
    <div className="poker-table">
      <section className="panel board-panel" aria-labelledby="board-heading">
        <div className="table-meta">
          <h2 id="board-heading">Hand {table.handId} <span className="muted">· {streets[table.street]}</span></h2>
          <span className="muted">Blinds {chips.format(settings.smallBlind)} / {chips.format(settings.bigBlind)}</span>
        </div>
        <div aria-label="Community cards" role="group">
          <CardRow cards={table.board} slots={5} />
        </div>
        <div className="table-meta">
          {room.stage === 'playing' && <strong>Pot · {chips.format(room.table.committedChips)} chips</strong>}
          <span className="muted">{room.spectatorCount} {room.spectatorCount === 1 ? 'spectator' : 'spectators'}{own ? '' : ' · You’re watching'}</span>
        </div>
        <p role="status">{turn ? (acting ? 'Your turn' : `${name(turn.seatId)} to act`) : 'Hand complete'}</p>
        {table.lastAction && <p className="muted">{name(table.lastAction.seatId)} {actionSummary(table.lastAction)}.</p>}
      </section>
      {room.stage === 'between-hands' && <HandResult table={room.table} name={name} />}
      {own && (
        <section className="panel private-hand" aria-labelledby="private-hand-heading">
          <h2 id="private-hand-heading">Your cards</h2>
          <CardRow cards={own.holeCards} />
          {turn && acting && (
            <BettingControls key={`${table.handId}:${turn.turnId}`} legalActions={own.legalActions} disabled={disabled} onAction={act} />
          )}
        </section>
      )}
      <section className="panel" aria-labelledby="table-players-heading">
        <h2 id="table-players-heading">Players</h2>
        <ul className="table-list table-seats">
          {table.players.map((player) => (
            <li key={player.seatId} className={player.seatId === turn?.seatId ? 'acting-seat' : undefined}>
              <div className="table-meta">
                <strong>{player.displayName}{player.seatId === own?.seatId && <span className="muted"> (you)</span>}</strong>
                <strong>{chips.format(player.stack)} chips</strong>
              </div>
              <div className="seat-status muted">
                {player.seatId === buttonSeatId && <span>Dealer</span>}
                {player.seatId === smallBlindSeatId && <span>Small blind</span>}
                {player.seatId === bigBlindSeatId && <span>Big blind</span>}
                {player.folded && <span>Folded</span>}
                {!player.connected && <span>Disconnected</span>}
                {turn && player.stack === 0 && !player.folded && <span>All in</span>}
                {turn && turn.seatId === player.seatId && <span>To act</span>}
              </div>
              {turn && <span className="muted">{chips.format(player.committedThisStreet)} this round · {chips.format(player.committedThisHand)} in pot</span>}
            </li>
          ))}
        </ul>
      </section>
      <RoomInvite key={room.code} code={room.code} />
      {(!own || room.stage === 'between-hands') && <button type="button" className="text-button" disabled={disabled} onClick={leave}>Leave room</button>}
    </div>
  )
}
