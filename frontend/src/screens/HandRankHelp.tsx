import { HAND_CATEGORIES } from '@cg-poker/shared'
import { useRef } from 'react'

import { PlayingCard } from '../components/PlayingCard'
import { handRanks } from '../handRanks'

const rankings = [...HAND_CATEGORIES].reverse()

export function HandRankHelp() {
  const dialog = useRef<HTMLDialogElement>(null)

  return (
    <>
      <button type="button" className="secondary hand-help-button" aria-label="Poker hand rankings" aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}>?</button>
      <dialog ref={dialog} className="hand-help-dialog" aria-labelledby="hand-help-title"
        onClick={(event) => { if (event.target === event.currentTarget) event.currentTarget.close() }}>
        <div className="hand-help-header">
          <h2 id="hand-help-title">Poker hand rankings</h2>
          <form method="dialog">
            <button className="secondary" type="submit">Close</button>
          </form>
        </div>
        <p className="hand-help-legend muted">Green outlines mark the cards that define the rank. Grey cards can break ties.</p>
        <ol aria-label="Hands from strongest to weakest">
          {rankings.map((category) => {
            const { name, description, example, highlighted } = handRanks[category]
            return (
              <li key={category}>
                <strong>{name}</strong>
                <p className="muted">{description}</p>
                <div className="card-row hand-example" role="group" aria-label={`${name} example`}>
                  {example.map((card, index) => (
                    <PlayingCard key={`${card.rank}-${card.suit}`} card={card} emphasis={index < highlighted ? 'rank' : 'kicker'} />
                  ))}
                </div>
              </li>
            )
          })}
        </ol>
      </dialog>
    </>
  )
}
