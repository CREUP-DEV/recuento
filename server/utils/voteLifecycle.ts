import type { H3Event } from 'h3'
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm'
import { db } from '#db'
import { events, votes, voteOptions } from '#db/schema'
import { calculateWinners } from '~~/shared/utils/winnerCalculation'
import { requireEventInAdminScope, requireVoteInAdminScope } from './adminVoteScope'
import { apiError } from './apiErrors'
import { isUniqueViolation } from './dbErrors'
import { writeAuditLog } from './auditLog'
import { emitVoteClosed, emitVoteStatusChange } from './sseManager'
import { emitVoteCountUpdate } from './voteCountEmitter'

// Serializes opens across instances: at most one vote is open at a time.
// deleteEvent takes it too, so it never misses a vote opened meanwhile.
export const OPEN_VOTE_LOCK_KEY = 1000001
// Partial unique index on votes.open (server/db/schema.ts).
const SINGLE_OPEN_VOTE_INDEX = 'idx_votes_single_open_global'

export async function openVote(event: H3Event, eventId: string, voteId: string) {
  const parentEvent = await requireEventInAdminScope(eventId)
  const vote = await requireVoteInAdminScope(eventId, voteId)

  if (vote.open) throw apiError(400, 'voteAlreadyOpen')
  if (!parentEvent.visible) throw apiError(409, 'voteOpenBlockedByHiddenEvent')
  if (!vote.visible) throw apiError(409, 'voteOpenBlockedByHiddenVote')

  const optionRows = await db
    .select({ canWin: voteOptions.canWin })
    .from(voteOptions)
    .where(and(eq(voteOptions.voteId, voteId), isNull(voteOptions.deletedAt)))

  if (optionRows.length === 0) throw apiError(409, 'voteMissingOptions')
  if (!optionRows.some((o) => o.canWin)) throw apiError(409, 'voteNoWinningOption')

  const updated = await db
    .transaction(async (tx) => {
      // The event stays visible until this commits: hiding or deleting it
      // updates this row, so it waits for the open and then sees the open vote,
      // or commits first and is seen here. Order: event, lock, votes.
      const [lockedEvent] = await tx
        .select({ visible: events.visible })
        .from(events)
        .where(and(eq(events.id, eventId), isNull(events.deletedAt)))
        .for('share')
      if (!lockedEvent) throw apiError(404, 'eventNotFound')
      if (!lockedEvent.visible) throw apiError(409, 'voteOpenBlockedByHiddenEvent')

      await tx.execute(sql`SELECT pg_advisory_xact_lock(${sql.raw(String(OPEN_VOTE_LOCK_KEY))})`)

      const [alreadyOpen] = await tx
        .select({ id: votes.id, eventId: votes.eventId, name: votes.name })
        .from(votes)
        .where(and(eq(votes.open, true), isNull(votes.deletedAt), ne(votes.id, voteId)))
        .limit(1)

      if (alreadyOpen) {
        throw apiError(409, 'voteOpenConflict', {
          data: {
            openVoteId: alreadyOpen.id,
            openEventId: alreadyOpen.eventId,
            openVoteName: alreadyOpen.name,
          },
        })
      }

      // The checks above read the vote before the lock: another request may
      // have opened, hidden or deleted it since. Only a closed, visible,
      // undeleted vote opens.
      const [result] = await tx
        .update(votes)
        .set({ open: true, startedAt: sql`now()`, endedAt: null })
        .where(
          and(
            eq(votes.id, voteId),
            eq(votes.open, false),
            eq(votes.visible, true),
            isNull(votes.deletedAt)
          )
        )
        .returning()

      if (!result) {
        const [current] = await tx
          .select({ deletedAt: votes.deletedAt, visible: votes.visible })
          .from(votes)
          .where(eq(votes.id, voteId))
          .limit(1)
        if (!current || current.deletedAt) throw apiError(404, 'voteNotFound')
        if (!current.visible) throw apiError(409, 'voteOpenBlockedByHiddenVote')
        throw apiError(409, 'voteAlreadyOpen')
      }
      return result
    })
    .catch((error: unknown) => {
      // Another open vote holds the single-open slot without passing the check
      // above (for instance a deleted vote left open): never a bare 500.
      if (isUniqueViolation(error, SINGLE_OPEN_VOTE_INDEX)) throw apiError(409, 'voteOpenConflict')
      throw error
    })

  emitVoteStatusChange({
    type: 'vote-status-change',
    voteId: updated.id,
    eventId: updated.eventId,
    open: true,
    visible: true,
    startedAt: updated.startedAt?.toISOString() ?? null,
    endedAt: null,
  })
  // Counts kept from an earlier round may already meet the minimum: the shared
  // emitter computes thresholdReached from the stored counts.
  emitVoteCountUpdate(updated.id)

  await writeAuditLog(event, {
    action: 'vote.open',
    targetType: 'vote',
    targetId: voteId,
    before: vote,
    after: updated,
  })

  return updated
}

export async function closeVote(event: H3Event, eventId: string, voteId: string) {
  const vote = await requireVoteInAdminScope(eventId, voteId)
  if (!vote.open) throw apiError(400, 'voteAlreadyClosed')

  const { updated, options, winnerIds, tiedIds } = await db.transaction(async (tx) => {
    const [closed] = await tx
      .update(votes)
      .set({ open: false, endedAt: sql`now()` })
      .where(and(eq(votes.id, voteId), eq(votes.open, true)))
      .returning()

    if (!closed) throw apiError(409, 'voteAlreadyClosed')

    const rows = await tx
      .select()
      .from(voteOptions)
      .where(and(eq(voteOptions.voteId, voteId), isNull(voteOptions.deletedAt)))
      .orderBy(asc(voteOptions.order))

    const winners = calculateWinners(
      rows.map((o) => ({ id: o.id, count: o.count, canWin: o.canWin })),
      closed.minimumVotes ?? null,
      closed.maxWinners ?? null
    )

    return {
      updated: closed,
      options: rows,
      winnerIds: [...winners.winnerIds],
      tiedIds: [...winners.tiedIds],
    }
  })

  emitVoteStatusChange({
    type: 'vote-status-change',
    voteId: updated.id,
    eventId: updated.eventId,
    open: false,
    visible: true,
    startedAt: updated.startedAt?.toISOString() ?? null,
    endedAt: updated.endedAt?.toISOString() ?? null,
  })

  emitVoteClosed({
    type: 'vote-closed',
    voteId: updated.id,
    eventId: updated.eventId,
    winnerIds: [...winnerIds],
    tiedIds: [...tiedIds],
    minimumVotes: updated.minimumVotes ?? null,
    maxWinners: updated.maxWinners ?? null,
    confettiEnabled: updated.confettiEnabled,
  })

  await writeAuditLog(event, {
    action: 'vote.close',
    targetType: 'vote',
    targetId: voteId,
    before: vote,
    after: {
      vote: updated,
      counts: options.map((o) => ({ id: o.id, label: o.label, count: o.count })),
      winnerIds,
      tiedIds,
    },
  })

  return { ...updated, winnerIds: [...winnerIds], tiedIds: [...tiedIds] }
}
