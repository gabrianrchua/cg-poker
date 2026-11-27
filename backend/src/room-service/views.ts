import { MAX_PLAYERS, type PublicRoom, type RoomEntry, type RoomSnapshot, type SettledTable } from '@cg-poker/shared'

import { getLegalActions, rankBestHand } from '../game-engine/index.js'
import {
  canDealNext, findHost, findReservation, freeSeatId, lateSeatingOpen, retiredChips, roomStage,
  seatDisplayName, totalChips, type BotSeat, type Guest, type HumanSeat, type Room, type RoomMatch, type Seat, type SeatReservation,
} from './model.js'

function lateSeatAvailability(room: Room): RoomEntry['lateSeating'] {
  const { match } = room
  if (!match) return null
  const { startingStack } = room.settings
  if (!lateSeatingOpen(match)) return { status: 'closed', startingStack }
  return { status: freeSeatId(room) === undefined ? 'full' : 'open', startingStack }
}

function projectLateSeating(
  availability: RoomEntry['lateSeating'],
  reservation: SeatReservation['kind'] | undefined,
  previouslySeated: boolean | undefined,
): RoomEntry['lateSeating'] {
  if (!availability || reservation === 'takeover') return null
  if (availability.status === 'closed') return availability
  if (reservation === 'late-seat') return { ...availability, status: 'reserved' }
  if (previouslySeated) return { ...availability, status: 'ineligible' }
  return availability
}

function occupiedSeatCount(room: Room): number {
  return room.seats.length + Array.from(room.reservations.values()).filter(({ kind }) => kind === 'late-seat').length
}

function availableBots(room: Room) {
  return room.seats.filter((seat): seat is BotSeat => seat.kind === 'bot' && !room.reservations.has(seat.seatId))
}

function isSeatedPlayer(seat: Seat): boolean {
  return seat.kind === 'bot' || seat.withdrawal === null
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
    seats: room.seats.filter(isSeatedPlayer).map((seat) => ({
      seatId: seat.seatId, displayName: seatDisplayName(seat), kind: seat.kind,
    })).sort((left, right) => left.seatId - right.seatId),
    lateSeating: projectLateSeating(lateSeatAvailability(room), findReservation(room, guest)?.[1].kind, room.match?.seatedGuests.has(guest)),
    takeoverSeats: stage === 'finished' || room.match?.eliminatedGuests.has(guest) ? []
      : availableBots(room).map((seat) => ({ seatId: seat.seatId, displayName: seat.displayName })),
  }
}

export function prepareRoomSnapshot(room: Room, spectatorCount: number): (guest: Guest) => RoomSnapshot {
  const seated = room.seats.filter(isSeatedPlayer)
  const host = findHost(room)
  const { match, replacement } = room
  const seatsByGuest = new Map<Guest, HumanSeat>()
  for (const seat of seated) {
    if (seat.kind === 'human') seatsByGuest.set(seat.guest, seat)
  }
  const reservationsByGuest = new Map<Guest, SeatReservation['kind']>()
  const takeovers: [number, Guest][] = []
  for (const [seatId, { kind, guest }] of room.reservations) {
    reservationsByGuest.set(guest, kind)
    if (kind === 'takeover') takeovers.push([seatId, guest])
  }
  const lateSeating = lateSeatAvailability(room)
  const vote = replacement && {
    eligible: replacement.eligible,
    approvals: replacement.approvals,
    summary: {
      proposalId: replacement.proposalId,
      targetSeatId: replacement.target.seatId,
      proposerSeatId: replacement.proposerSeatId,
      approvalCount: replacement.approvals.size,
      requiredApprovals: replacement.eligible.size,
    },
  }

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
    spectatorCount,
  }

  function projectRecipient(guest: Guest, seat: HumanSeat | undefined) {
    const reservation = reservationsByGuest.get(guest)
    return {
      canTakeOver: !seat && !match?.outcome && !match?.eliminatedGuests.has(guest) && reservation !== 'late-seat',
      takeovers: takeovers.map(([seatId, requester]) => ({ seatId, isMine: guest === requester })),
      lateSeating: projectLateSeating(lateSeating, reservation, match?.seatedGuests.has(guest)),
      replacement: vote && {
        ...vote.summary,
        voter: !seat || !vote.eligible.has(seat.seatId) ? 'ineligible' as const
          : vote.approvals.has(seat.seatId) ? 'approved' as const : 'eligible' as const,
      },
    }
  }

  const spectator = { role: 'spectator' } as const
  if (!match) {
    return (guest) => {
      const seat = seatsByGuest.get(guest)
      return {
        ...common,
        ...projectRecipient(guest, seat),
        stage: 'waiting',
        self: seat ? { role: 'player', seatId: seat.seatId } : spectator,
      }
    }
  }

  const shared = projectMatch(room, match)
  const { hand } = match
  return (guest) => {
    const seat = seatsByGuest.get(guest)
    const own = seat && hand.handId > seat.seatedAfterHand ? hand.state.players.find(({ seatId }) => seatId === seat.seatId) : undefined
    const player = own && {
      role: 'player' as const,
      seatId: own.seatId,
      holeCards: own.holeCards,
      category: hand.state.board.length >= 3 ? rankBestHand([...own.holeCards, ...hand.state.board]).category : null,
      legalActions: getLegalActions(hand.state, own.seatId),
    }
    const fields = projectRecipient(guest, seat)
    if (shared.stage === 'playing') return { ...common, ...fields, ...shared, self: player ?? spectator }
    const self = player ?? (seat ? { role: 'player' as const, seatId: seat.seatId, holeCards: null, category: null, legalActions: [] } : spectator)
    return { ...common, ...fields, ...shared, self }
  }
}

function projectMatch(room: Room, match: RoomMatch) {
  const { hand } = match
  const { state, settlement } = hand
  const progress = { totalChips: totalChips(match), retiredChips: retiredChips(match), exits: [...match.exits], lateEntries: [...match.lateEntries] }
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
      match: progress,
      table: { ...table, result, pots: settlement.pots, refund: settlement.refund },
    }
    return match.outcome
      ? { ...settled, stage: 'finished' as const, outcome: match.outcome }
      : { ...settled, stage: 'between-hands' as const, canDealNext: canDealNext(room) }
  }

  if (state.phase.kind !== 'betting') throw new Error('A completed hand needs settlement.')
  return {
    stage: 'playing' as const,
    match: progress,
    table: {
      ...table,
      turn: { turnId: hand.turnId, seatId: state.phase.actingSeatId },
      committedChips: state.players.reduce((total, player) => total + player.committedThisHand, 0),
    },
  }
}
