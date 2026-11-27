import { MAX_PLAYERS, type PublicRoom, type RoomEntry, type RoomSnapshot, type SettledTable } from '@cg-poker/shared'

import { getLegalActions } from '../game-engine/index.js'
import {
  canDealNext, canStart, findHost, findReservation, findSeat, freeSeatId, lateSeatingOpen, retiredChips, roomStage,
  seatDisplayName, totalChips, type BotSeat, type Guest, type Room,
} from './model.js'

function projectLateSeating(room: Room, guest: Guest): RoomEntry['lateSeating'] {
  const { match } = room
  if (!match) return null
  const reservation = findReservation(room, guest)?.[1]
  if (reservation?.kind === 'takeover') return null
  const { startingStack } = room.settings
  if (!lateSeatingOpen(match)) return { status: 'closed', startingStack }
  if (reservation) return { status: 'reserved', startingStack }
  if (match.seatedGuests.has(guest)) return { status: 'ineligible', startingStack }
  return { status: freeSeatId(room) === undefined ? 'full' : 'open', startingStack }
}

function occupiedSeatCount(room: Room): number {
  return room.seats.length + Array.from(room.reservations.values()).filter(({ kind }) => kind === 'late-seat').length
}

function availableBots(room: Room) {
  return room.seats.filter((seat): seat is BotSeat => seat.kind === 'bot' && !room.reservations.has(seat.seatId))
}

export function projectPublicRoom(room: Room): PublicRoom | undefined {
  if (room.visibility !== 'public') return undefined
  const host = findHost(room)
  const stage = roomStage(room)
  if (!host || stage === 'finished') return undefined

  const playerCount = occupiedSeatCount(room)
  return {
    code: room.code,
    hostName: host.guest.displayName,
    stage,
    playerCount,
    openSeatCount: !room.match || lateSeatingOpen(room.match) ? MAX_PLAYERS - playerCount : 0,
    takeoverSeatCount: availableBots(room).length,
  }
}

export function projectRoomEntry(room: Room, guest: Guest): RoomEntry {
  const stage = roomStage(room)
  return {
    code: room.code,
    stage,
    playerCount: occupiedSeatCount(room),
    lateSeating: projectLateSeating(room, guest),
    takeoverSeats: stage === 'finished' || room.match?.eliminatedGuests.has(guest) ? []
      : availableBots(room).map((seat) => ({ seatId: seat.seatId, displayName: seat.displayName })),
  }
}

export function projectRoom(room: Room, guest: Guest): RoomSnapshot {
  const seat = findSeat(room, guest)
  const seated = room.seats.filter((seat) => seat.kind === 'bot' || !seat.withdrawal)
  const host = findHost(room)
  const { match, replacement } = room

  const common = {
    code: room.code,
    visibility: room.visibility,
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
      reconnectUntil: player.kind === 'human' ? player.reconnectUntil : null,
      nextHandStack: match?.hand.settlement && (!match.hand.participants.has(player.seatId) || match.hand.departures.has(player.seatId))
        ? match.nextStacks.get(player.seatId) ?? null : null,
    })).sort((left, right) => left.seatId - right.seatId),
    spectatorCount: Array.from(room.spectators).filter((spectator) => spectator.connectionId !== undefined).length,
    canTakeOver: !seat && !match?.outcome && !match?.eliminatedGuests.has(guest)
      && findReservation(room, guest)?.[1].kind !== 'late-seat',
    takeovers: [...room.reservations].flatMap(([seatId, { kind, guest: requester }]) => kind === 'takeover'
      ? [{ seatId, isMine: guest === requester }] : []),
    lateSeating: projectLateSeating(room, guest),
    replacement: replacement && {
      proposalId: replacement.proposalId,
      targetSeatId: replacement.target.seatId,
      proposerSeatId: replacement.proposerSeatId,
      approvalCount: replacement.approvals.size,
      requiredApprovals: replacement.eligible.size,
      voter: !seat || !replacement.eligible.has(seat.seatId) ? 'ineligible' as const
        : replacement.approvals.has(seat.seatId) ? 'approved' as const : 'eligible' as const,
    },
  }
  const spectator = { role: 'spectator' } as const
  if (!match) {
    return {
      ...common,
      stage: 'waiting',
      self: seat ? { role: 'player', seatId: seat.seatId, canStart: canStart(room, guest) } : spectator,
    }
  }

  const { hand } = match
  const { state, settlement } = hand
  const progress = { totalChips: totalChips(match), retiredChips: retiredChips(match), exits: [...match.exits], lateEntries: [...match.lateEntries] }
  const own = seat && hand.handId > seat.seatedAfterHand ? state.players.find(({ seatId }) => seatId === seat.seatId) : undefined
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
      const exitReason = hand.departures.get(player.seatId) ?? null
      const participant = exitReason === null ? room.seats.find(({ seatId }) => seatId === player.seatId) : undefined
      return {
        seatId: player.seatId,
        ...hand.participants.get(player.seatId)!,
        connected: participant !== undefined && (participant.kind === 'bot'
          || (participant.guest.connectionId !== undefined && !participant.withdrawal)),
        reconnectUntil: participant?.kind === 'human' ? participant.reconnectUntil : null,
        withdrawal: participant?.kind === 'human' ? participant.withdrawal : null,
        exitReason,
        stack: settlement ? (exitReason ? 0 : match.nextStacks.get(player.seatId)!) : player.stack,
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
      self: seat && !own ? { role: 'player' as const, seatId: seat.seatId, holeCards: null, legalActions: [] } : self,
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
