import type { H3Event } from 'h3'
import type { z } from 'zod'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { db } from '#db'
import { events, votes } from '#db/schema'
import {
  type createEventSchema,
  type updateEventSchema,
  validateEventDateRange,
} from '#validation/events'
import { apiError } from './apiErrors'
import { writeAuditLog } from './auditLog'
import { deleteBannerFileIfUnused } from './bannerCleanup'
import { pickDefined } from './pickDefined'
import { generateEventSlug, isEventSlugConflict } from './slug'
import { emitContentChanged, emitVoteStatusChange } from './sseManager'
import { OPEN_VOTE_LOCK_KEY } from './voteLifecycle'

type EventRow = typeof events.$inferSelect

export async function createAdminEvent(event: H3Event, data: z.infer<typeof createEventSchema>) {
  const created = await db
    .transaction(async (tx) => {
      const [orderRow] = await tx
        .select({ nextOrder: sql<number>`coalesce(max(${events.order}) + 1, 0)` })
        .from(events)
        .where(sql`${events.deletedAt} IS NULL`)

      const slug = data.slug ?? (await generateEventSlug(data.name, tx))

      const [inserted] = await tx
        .insert(events)
        .values({
          name: data.name,
          slug,
          startDate: data.startDate,
          endDate: data.endDate,
          visible: data.visible,
          order: orderRow?.nextOrder ?? 0,
        })
        .returning()

      return inserted
    })
    .catch((error: unknown) => {
      if (isEventSlugConflict(error)) throw apiError(409, 'eventSlugTaken')
      throw error
    })

  if (!created) throw apiError(500, 'eventCreateFailed')

  emitContentChanged({ type: 'content-changed', scope: 'events', eventId: created.id })
  await writeAuditLog(event, {
    action: 'event.create',
    targetType: 'event',
    targetId: created.id,
    after: created,
  })

  return created
}

/** An event with an open vote cannot be hidden. */
async function requireNoOpenVote(executor: Pick<typeof db, 'select'>, eventId: string) {
  const [openVote] = await executor
    .select({ id: votes.id })
    .from(votes)
    .where(and(eq(votes.eventId, eventId), eq(votes.open, true)))
    .limit(1)

  if (openVote) throw apiError(409, 'eventHasOpenVote')
}

/**
 * Applies a validated PATCH to `existing` (an undeleted event, read before the
 * body so an unknown event answers 404 whatever the body holds).
 */
export async function updateEvent(
  event: H3Event,
  existing: EventRow,
  data: z.infer<typeof updateEventSchema>
) {
  const id = existing.id
  const startDate = data.startDate ?? existing.startDate
  const endDate = data.endDate ?? existing.endDate

  if (!validateEventDateRange(startDate, endDate)) {
    throw apiError(400, 'invalidDateRange')
  }

  if (data.visible === false) await requireNoOpenVote(db, id)

  const updateData = pickDefined(data, [
    'name',
    'slug',
    'startDate',
    'endDate',
    'visible',
    'banner',
  ])
  const renamedWithoutSlug =
    data.name && data.slug === undefined && data.name !== existing.name ? data.name : null

  if (Object.keys(updateData).length === 0) {
    throw apiError(400, 'missingUpdateFields')
  }

  // A transaction keeps the slug's advisory lock until the update commits.
  const [updated] = await db
    .transaction(async (tx) => {
      if (renamedWithoutSlug) {
        updateData.slug = await generateEventSlug(renamedWithoutSlug, tx, id)
      }
      // A delete that committed since the lookup leaves nothing to update.
      const rows = await tx
        .update(events)
        .set(updateData)
        .where(and(eq(events.id, id), isNull(events.deletedAt)))
        .returning()
      if (rows.length === 0) throw apiError(404, 'eventNotFound')
      // openVote holds the event FOR SHARE: a vote opened since the check above
      // has committed by the time the update gets the row, and is seen here.
      if (data.visible === false) await requireNoOpenVote(tx, id)
      return rows
    })
    .catch((error: unknown) => {
      if (isEventSlugConflict(error)) throw apiError(409, 'eventSlugTaken')
      throw error
    })

  // The PATCH only removes a banner (uploads go through banner.post.ts).
  if (data.banner === null && existing.banner) {
    await deleteBannerFileIfUnused(existing.banner)
  }

  if (data.visible !== undefined) {
    const eventVotes = await db
      .select({
        id: votes.id,
        open: votes.open,
        visible: votes.visible,
        startedAt: votes.startedAt,
        endedAt: votes.endedAt,
      })
      .from(votes)
      .where(eq(votes.eventId, id))

    for (const v of eventVotes) {
      emitVoteStatusChange({
        type: 'vote-status-change',
        voteId: v.id,
        eventId: id,
        open: v.open,
        visible: data.visible && v.visible,
        startedAt: v.startedAt?.toISOString() ?? null,
        endedAt: v.endedAt?.toISOString() ?? null,
      })
    }
  }

  emitContentChanged({ type: 'content-changed', scope: 'event', eventId: id })
  await writeAuditLog(event, {
    action: 'event.update',
    targetType: 'event',
    targetId: id,
    before: existing,
    after: updated,
  })

  return updated
}

/** Soft-deletes an event and its votes, closing the open one if any. */
export async function deleteEvent(event: H3Event, id: string) {
  // One transaction, and the event row first: createVote holds it FOR SHARE
  // while it inserts, so no vote can land under the event once it is deleted.
  const { deleted, openVote } = await db.transaction(async (tx) => {
    const deletedAt = new Date()
    const [deletedRow] = await tx
      .update(events)
      .set({ visible: false, deletedAt })
      .where(and(eq(events.id, id), isNull(events.deletedAt)))
      .returning()

    if (!deletedRow) {
      throw apiError(404, 'eventNotFound')
    }

    // An open that committed first is visible here (and broadcast as closed);
    // one that comes later finds the event deleted. Order: event, lock, votes,
    // as in openVote, so the two cannot deadlock.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${sql.raw(String(OPEN_VOTE_LOCK_KEY))})`)

    const [openRow] = await tx
      .select({
        id: votes.id,
        eventId: votes.eventId,
        startedAt: votes.startedAt,
      })
      .from(votes)
      .where(and(eq(votes.eventId, id), eq(votes.open, true)))
      .limit(1)

    await tx
      .update(votes)
      .set({ visible: false, open: false, deletedAt })
      .where(eq(votes.eventId, id))

    return { deleted: deletedRow, openVote: openRow }
  })

  if (openVote) {
    emitVoteStatusChange({
      type: 'vote-status-change',
      voteId: openVote.id,
      eventId: openVote.eventId,
      open: false,
      visible: false,
      startedAt: openVote.startedAt?.toISOString() ?? null,
      endedAt: new Date().toISOString(),
    })
  }

  emitContentChanged({ type: 'content-changed', scope: 'events', eventId: id })
  await writeAuditLog(event, {
    action: 'event.delete',
    targetType: 'event',
    targetId: id,
    before: deleted,
  })
}
