import type { RoomEntry, RoomSnapshot, SettledTable } from '@cg-poker/shared'

import { getLegalActions } from '../game-engine/index.js'
import { canStart, findSeat, roomStage, type Guest, type Room } from './model.js'

export function projectRoomEntry(room: Room): RoomEntry {
  return { code: room.code, stage: roomStage(room), playerCount: room.seats.length }
}

export function projectRoom(room: Room, guest: Guest): RoomSnapshot {
  const seat = findSeat(room, guest)
  const host = room.seats[0]?.guest

  const common = {
    code: room.code,
    revision: room.revision,
    lobbyVersion: room.lobbyVersion,
    settings: { ...room.settings },
    seats: room.seats.map(({ seatId, guest, ready }) => ({
      seatId,
      displayName: guest.displayName,
      host: guest === host,
      connected: guest.connectionId !== undefined,
      ready,
    })).sort((left, right) => left.seatId - right.seatId),
    spectatorCount: Array.from(room.spectators).filter((spectator) => spectator.connectionId !== undefined).length,
  }
  const spectator = { role: 'spectator' } as const
  const hand = room.hand
  if (!hand) {
    return {
      ...common,
      stage: 'waiting',
      self: seat ? { role: 'player', seatId: seat.seatId, canStart: canStart(room, guest) } : spectator,
    }
  }

  const { state, settlement } = hand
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
    players: state.players.map((player) => ({
      seatId: player.seatId,
      displayName: hand.names.get(player.seatId)!,
      connected: common.seats.some((seat) => seat.seatId === player.seatId && seat.connected),
      stack: settlement?.stacks.find(({ seatId }) => seatId === player.seatId)?.stack ?? player.stack,
      folded: player.folded,
      committedThisStreet: player.committedThisStreet,
      committedThisHand: player.committedThisHand,
    })),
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
    return {
      ...common,
      stage: 'between-hands',
      self,
      table: { ...table, result, pots: settlement.pots, refund: settlement.refund },
    }
  }

  if (state.phase.kind !== 'betting') throw new Error('A completed hand needs settlement.')
  return {
    ...common,
    stage: 'playing',
    self,
    table: {
      ...table,
      turn: { turnId: hand.turnId, seatId: state.phase.actingSeatId },
      committedChips: state.players.reduce((total, player) => total + player.committedThisHand, 0),
    },
  }
}
