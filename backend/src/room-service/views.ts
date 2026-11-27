import type { RoomEntry, RoomSnapshot, SettledTable } from '@cg-poker/shared'

import { getLegalActions } from '../game-engine/index.js'
import { canDealNext, canStart, findHost, findSeat, retiredChips, roomStage, seatDisplayName, type Guest, type Room } from './model.js'

export function projectRoomEntry(room: Room): RoomEntry {
  return { code: room.code, stage: roomStage(room), playerCount: room.seats.filter((seat) => seat.kind === 'bot' || !seat.withdrawal).length }
}

export function projectRoom(room: Room, guest: Guest): RoomSnapshot {
  const seat = findSeat(room, guest)
  const seated = room.seats.filter((seat) => seat.kind === 'bot' || !seat.withdrawal)
  const host = findHost(room)

  const common = {
    code: room.code,
    revision: room.revision,
    lobbyVersion: room.lobbyVersion,
    settings: { ...room.settings },
    seats: seated.map((player) => ({
      seatId: player.seatId,
      displayName: seatDisplayName(player),
      kind: player.kind,
      host: player === host,
      connected: player.kind === 'bot' || player.guest.connectionId !== undefined,
      ready: player.kind === 'bot' || player.ready,
    })).sort((left, right) => left.seatId - right.seatId),
    spectatorCount: Array.from(room.spectators).filter((spectator) => spectator.connectionId !== undefined).length,
  }
  const spectator = { role: 'spectator' } as const
  const match = room.match
  if (!match) {
    return {
      ...common,
      stage: 'waiting',
      self: seat ? { role: 'player', seatId: seat.seatId, canStart: canStart(room, guest) } : spectator,
    }
  }

  const { hand } = match
  const { state, settlement } = hand
  const progress = { totalChips: match.totalChips, retiredChips: retiredChips(match), exits: [...match.exits] }
  const own = state.players.find(({ seatId }) => seatId === seat?.seatId)
  const self = own ? {
    role: 'player' as const,
    seatId: own.seatId,
    holeCards: own.holeCards,
    legalActions: getLegalActions(state, own.seatId),
  } : spectator
  const table = {
    handId: hand.handId,
    positions: state.positions,
    street: state.street,
    board: state.board,
    lastAction: hand.lastAction,
    players: state.players.map((player) => {
      const participant = room.seats.find(({ seatId }) => seatId === player.seatId)
      const exited = match.exits.some(({ seatId }) => seatId === player.seatId)
      return {
        seatId: player.seatId,
        ...hand.participants.get(player.seatId)!,
        connected: participant !== undefined && (participant.kind === 'bot'
          || (participant.guest.connectionId !== undefined && !participant.withdrawal)),
        reconnectUntil: participant?.kind === 'human' ? participant.reconnectUntil : null,
        withdrawal: participant?.kind === 'human' ? participant.withdrawal : null,
        stack: exited ? 0 : (settlement?.stacks.find(({ seatId }) => seatId === player.seatId)?.stack ?? player.stack),
        folded: player.folded,
        committedThisStreet: player.committedThisStreet,
        committedThisHand: player.committedThisHand,
      }
    }),
  }

  if (settlement) {
    const result: SettledTable['result'] = settlement.kind === 'uncontested'
      ? { kind: 'uncontested', winnerSeatId: settlement.winnerSeatId }
      : {
          kind: 'showdown',
          revealed: settlement.ranks.map(({ seatId, rank }) => ({
            seatId,
            holeCards: state.players.find((player) => player.seatId === seatId)!.holeCards,
            category: rank.category,
          })),
        }
    const settled = {
      ...common,
      self,
      match: progress,
      table: { ...table, result, pots: settlement.pots, refund: settlement.refund },
    }
    return match.outcome
      ? { ...settled, stage: 'finished', outcome: match.outcome }
      : { ...settled, stage: 'between-hands', canDealNext: canDealNext(room) }
  }

  if (state.phase.kind !== 'betting') throw new Error('A completed hand needs settlement.')
  return {
    ...common,
    stage: 'playing',
    self,
    match: progress,
    table: {
      ...table,
      turn: { turnId: hand.turnId, seatId: state.phase.actingSeatId },
      committedChips: state.players.reduce((total, player) => total + player.committedThisHand, 0),
    },
  }
}
