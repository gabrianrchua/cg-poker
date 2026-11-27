import type { Card } from '@cg-poker/shared'

const suits = { clubs: '♣', diamonds: '♦', hearts: '♥', spades: '♠' } as const
const faceRanks: Partial<Record<Card['rank'], readonly [string, string]>> = {
  10: ['10', 'Ten'], 11: ['J', 'Jack'], 12: ['Q', 'Queen'], 13: ['K', 'King'], 14: ['A', 'Ace'],
}
const emphasisDescriptions = { rank: 'Defines the rank', kicker: 'Kicker' } as const

export function PlayingCard({ card, emphasis }: { card: Card; emphasis?: keyof typeof emphasisDescriptions }) {
  const [face, name] = faceRanks[card.rank] ?? [String(card.rank), String(card.rank)]
  const classes = ['playing-card']
  if (card.suit === 'diamonds' || card.suit === 'hearts') classes.push('red-card')
  if (emphasis) classes.push(`${emphasis}-card`)

  return (
    <span className={classes.join(' ')} role="img" aria-label={`${name} of ${card.suit}`}
      aria-description={emphasis && emphasisDescriptions[emphasis]}>
      <span aria-hidden="true">{face}</span>
      <span aria-hidden="true">{suits[card.suit]}</span>
    </span>
  )
}
