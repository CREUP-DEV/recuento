import type { H3Event } from 'h3'
import type { z } from 'zod'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { db } from '#db'
import { events, votes } from '#db/schema'
import type { createVoteSchema, updateVoteSchema } from '#validation/votes'
import { apiError } from './apiErrors'
import { writeAuditLog } from './auditLog'
import { pickDefined } from './pickDefined'
import { hasRecordedVotes } from './recordedVotes'
import { generateVoteSlug, isVoteSlugConflict } from './slug'
import { emitContentChanged, emitVoteStatusChange } from './sseManager'
import { emitVoteCountUpdate } from './voteCountEmitter'

type VoteRow = typeof votes.$inferSelect

/**
 * The event a new vote goes into must exist and not be deleted. Checked before
 * the body is read, so an unknown event answers 404 whatever the body holds;
 * createVote checks again under a lock.
 */
export async function requireVoteParentEvent(eventId: string) {
  const [parentEvent] = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.id, eventId), isNull(events.deletedAt)))
    .limit(1)

  if (!parentEvent) {
    throw apiError(404, 'eventNotFound')
  }
}

export async function createVote(
  event: H3Event,
  eventId: string,
  data: z.infer<typeof createVoteSchema>
) {
  const created = await db
    .transaction(async (tx) => {
      // Held until the insert commits: deleteEvent updates this row first, so
      // a delete either waits for the vote (and soft-deletes it with the rest)
      // or commits before this lock, and the vote is refused.
      const [parentEvent] = await tx
        .select({ id: events.id })
        .from(events)
        .where(and(eq(events.id, eventId), isNull(events.deletedAt)))
        .for('share')
      if (!parentEvent) throw apiError(404, 'eventNotFound')

      const [orderRow] = await tx
        .select({ nextOrder: sql<number>`coalesce(max(${votes.order}) + 1, 0)` })
        .from(votes)
        .where(and(eq(votes.eventId, eventId), sql`${votes.deletedAt} IS NULL`))

      const slug = data.slug ?? (await generateVoteSlug(data.name, eventId, tx))

      const [inserted] = await tx
        .insert(votes)
        .values({
          eventId,
          name: data.name,
          slug,
          visible: data.visible,
          order: orderRow?.nextOrder ?? 0,
          minimumVotes: data.minimumVotes ?? null,
          maxWinners: data.maxWinners ?? null,
          confettiEnabled: data.confettiEnabled ?? true,
        })
        .returning()

      return inserted
    })
    .catch((error: unknown) => {
      if (isVoteSlugConflict(error)) throw apiError(409, 'voteSlugTaken')
      throw error
    })

  if (!created) throw apiError(500, 'voteCreateFailed')

  emitContentChanged({ type: 'content-changed', scope: 'vote', eventId, voteId: created.id })
  await writeAuditLog(event, {
    action: 'vote.create',
    targetType: 'vote',
    targetId: created.id,
    after: created,
  })

  return created
}

/**
 * Applies a validated PATCH to `currentVote` (read through
 * requireVoteInAdminScope before the body).
 */
export async function updateVote(
  event: H3Event,
  eventId: string,
  currentVote: VoteRow,
  data: z.infer<typeof updateVoteSchema>
) {
  const voteId = currentVote.id

  const changesResultSettings = data.minimumVotes !== undefined || data.maxWinners !== undefined

  // Why this PATCH needs a closed vote, or null when it does not.
  const openVoteError =
    data.visible === false
      ? 'voteHiddenOpenBlocked'
      : changesResultSettings
        ? 'voteResultSettingsLocked'
        : null

  if (currentVote.open && openVoteError) throw apiError(409, openVoteError)

  const updateData = pickDefined(data, [
    'name',
    'slug',
    'visible',
    'minimumVotes',
    'maxWinners',
    'confettiEnabled',
  ])
  const renamedWithoutSlug =
    data.name && data.slug === undefined && data.name !== currentVote.name ? data.name : null

  if (Object.keys(updateData).length === 0) {
    throw apiError(400, 'missingUpdateFields')
  }

  // A transaction keeps the slug's advisory lock until the update commits.
  const [updated] = await db
    .transaction(async (tx) => {
      if (renamedWithoutSlug) {
        updateData.slug = await generateVoteSlug(renamedWithoutSlug, eventId, tx, voteId)
      }
      // A vote deleted since the lookup (alone or with its event) is not updated.
      const inScope = and(eq(votes.id, voteId), eq(votes.eventId, eventId), isNull(votes.deletedAt))
      const rows = await tx
        .update(votes)
        .set(updateData)
        .where(openVoteError ? and(inScope, eq(votes.open, false)) : inScope)
        .returning()

      // Opened since the lookup: refused like a vote that was already open.
      if (rows.length === 0 && openVoteError) {
        const [current] = await tx.select({ id: votes.id }).from(votes).where(inScope).limit(1)
        if (current) throw apiError(409, openVoteError)
      }

      // The update above holds the row of a closed vote, so its counts stay
      // put. Throwing rolls the update back: a result already recorded keeps
      // the settings it was closed with.
      if (rows.length > 0 && changesResultSettings && (await hasRecordedVotes(tx, voteId))) {
        throw apiError(409, 'voteResultRecorded')
      }
      return rows
    })
    .catch((error: unknown) => {
      if (isVoteSlugConflict(error)) throw apiError(409, 'voteSlugTaken')
      throw error
    })

  if (!updated) {
    throw apiError(404, 'voteNotFound')
  }

  if (data.visible !== undefined) {
    emitVoteStatusChange({
      type: 'vote-status-change',
      voteId: updated.id,
      eventId,
      open: updated.open,
      visible: updated.visible,
      startedAt: updated.startedAt?.toISOString() ?? null,
      endedAt: updated.endedAt?.toISOString() ?? null,
    })
  }

  // Public pages of a closed vote recompute winners and threshold marks from
  // the settings that travel with the counts.
  if (
    !updated.open &&
    (data.minimumVotes !== undefined ||
      data.maxWinners !== undefined ||
      data.confettiEnabled !== undefined)
  ) {
    emitVoteCountUpdate(voteId)
  }

  emitContentChanged({ type: 'content-changed', scope: 'vote', eventId, voteId })
  await writeAuditLog(event, {
    action: 'vote.update',
    targetType: 'vote',
    targetId: voteId,
    before: currentVote,
    after: updated,
  })

  return updated
}
