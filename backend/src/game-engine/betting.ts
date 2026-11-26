import { dealHand, dealNextStreet, getTurnOrder, type DealtHand, type StartHandInput } from './hand.js'

export type BettingAction =
  | { readonly kind: 'check' | 'call' | 'fold' | 'all-in' }
  // Bet and raise amounts are the player's total commitment for the current street.
  | { readonly kind: 'bet' | 'raise'; readonly to: number }

export type LegalAction =
  | { readonly kind: 'check' | 'fold' }
  | { readonly kind: 'call'; readonly chips: number }
  | { readonly kind: 'bet' | 'raise'; readonly minTo: number; readonly maxTo: number }
  | { readonly kind: 'all-in'; readonly to: number }

interface BettingRound {
  readonly wagerTo: number
  // The size of the next full raise, measured above the current wager.
  readonly minimumRaise: number
  // Blinds don't count as actions. Record the wager each player last acted on this street.
  readonly actedAt: Readonly<Partial<Record<number, number>>>
}

export type HandPhase =
  | (BettingRound & { readonly kind: 'betting'; readonly actingSeatId: number })
  | { readonly kind: 'uncontested'; readonly winnerSeatId: number }
  | { readonly kind: 'showdown' }

export interface HandState extends DealtHand {
  readonly phase: HandPhase
}

export type BettingResult =
  | { readonly accepted: true; readonly state: HandState }
  | { readonly accepted: false; readonly state: HandState; readonly reason: 'hand-ended' | 'out-of-turn' | 'illegal-action' }

export function startHand(input: StartHandInput): HandState {
  return openStreet(dealHand(input))
}

export function getLegalActions(hand: HandState, seatId: number): readonly LegalAction[] {
  const { phase } = hand
  if (phase.kind !== 'betting' || phase.actingSeatId !== seatId) return []

  const player = hand.players.find((seat) => seat.seatId === seatId)!
  const { wagerTo, minimumRaise, actedAt } = phase
  const owed = wagerTo - player.committedThisStreet
  const stackTo = player.committedThisStreet + player.stack
  const lastWager = actedAt[seatId]
  const canRaise = (lastWager === undefined || wagerTo - lastWager >= minimumRaise)
    && hand.players.some((seat) => seat.seatId !== seatId && !seat.folded && seat.stack > 0)
  const minTo = wagerTo + minimumRaise

  const actions: LegalAction[] = [{ kind: 'fold' }]
  actions.push(owed > 0 ? { kind: 'call', chips: Math.min(owed, player.stack) } : { kind: 'check' })
  if (canRaise && stackTo >= minTo) {
    actions.push({ kind: wagerTo === 0 ? 'bet' : 'raise', minTo, maxTo: stackTo })
  }
  if (stackTo <= wagerTo || canRaise) actions.push({ kind: 'all-in', to: stackTo })
  return actions
}

export function applyBettingAction(hand: HandState, seatId: number, action: BettingAction): BettingResult {
  const { phase, ...dealt } = hand
  if (phase.kind !== 'betting') return { accepted: false, state: hand, reason: 'hand-ended' }
  if (phase.actingSeatId !== seatId) return { accepted: false, state: hand, reason: 'out-of-turn' }

  const option = getLegalActions(hand, seatId).find((legal) => legal.kind === action.kind)
  const player = hand.players.find((seat) => seat.seatId === seatId)!
  const committedTo = option && getCommitment(player.committedThisStreet, action, option)
  if (committedTo === undefined) return { accepted: false, state: hand, reason: 'illegal-action' }

  const paid = committedTo - player.committedThisStreet
  const players = hand.players.map((seat) => seat === player ? {
    ...player,
    folded: action.kind === 'fold',
    stack: player.stack - paid,
    committedThisStreet: committedTo,
    committedThisHand: player.committedThisHand + paid,
  } : seat)

  const wagerTo = Math.max(phase.wagerTo, committedTo)
  const round: BettingRound = {
    wagerTo,
    minimumRaise: Math.max(phase.minimumRaise, wagerTo - phase.wagerTo),
    actedAt: { ...phase.actedAt, [seatId]: wagerTo },
  }
  return { accepted: true, state: advance({ ...dealt, players }, round, seatId) }
}

function getCommitment(committed: number, action: BettingAction, option: LegalAction): number | undefined {
  switch (option.kind) {
    case 'fold':
    case 'check':
      return committed
    case 'call':
      return committed + option.chips
    case 'all-in':
      return option.to
    case 'bet':
    case 'raise':
      if ('to' in action && Number.isSafeInteger(action.to) && action.to >= option.minTo && action.to <= option.maxTo) {
        return action.to
      }
      return undefined
  }
}

function openStreet(hand: DealtHand): HandState {
  const minimumRaise = hand.blinds.bigBlind
  return advance(hand, {
    wagerTo: hand.street === 'preflop' ? minimumRaise : 0,
    minimumRaise,
    actedAt: {},
  })
}

function advance(hand: DealtHand, round: BettingRound, afterSeatId?: number): HandState {
  const livePlayers = hand.players.filter((player) => !player.folded)
  if (livePlayers.length === 1) {
    return { ...hand, phase: { kind: 'uncontested', winnerSeatId: livePlayers[0]!.seatId } }
  }

  const turnOrder = getTurnOrder(hand, afterSeatId)
  if (turnOrder.length < 2) {
    const player = livePlayers.find((seat) => seat.stack > 0)
    const wagerTo = Math.max(...livePlayers.map((seat) => seat.committedThisStreet))
    // A sole player with chips only has to answer chips already committed by a live opponent.
    if (player && player.committedThisStreet < wagerTo) {
      return { ...hand, phase: { ...round, kind: 'betting', wagerTo, actingSeatId: player.seatId } }
    }
    return showdown(hand)
  }

  const actingSeatId = turnOrder.find((seatId) => round.actedAt[seatId] !== round.wagerTo)
  if (actingSeatId !== undefined) return { ...hand, phase: { ...round, kind: 'betting', actingSeatId } }

  return hand.street === 'river' ? showdown(hand) : openStreet(dealNextStreet(hand))
}

function showdown(hand: DealtHand): HandState {
  let dealt = hand
  while (dealt.street !== 'river') dealt = dealNextStreet(dealt)
  return { ...dealt, phase: { kind: 'showdown' } }
}
