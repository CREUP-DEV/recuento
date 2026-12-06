import { and, eq, sql } from 'drizzle-orm'
import { defineEventHandler, getRouterParam } from 'h3'
import { db } from '#db'
import { events, votes } from '#db/schema'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { deleteBannerFileIfUnused } from '#server-utils/bannerCleanup'
import { pickDefined } from '#server-utils/pickDefined'
import { emitContentChanged, emitVoteStatusChange } from '#server-utils/sseManager'
import { updateEventSchema, validateEventDateRange } from '#validation/events'
import { generateEventSlug, isEventSlugConflict } from '#server-utils/slug'
import { writeAuditLog } from '#server-utils/auditLog'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw apiError(400, 'requiredId')

  const [existing] = await db
    .select()
    .from(events)
    .where(and(eq(events.id, id), sql`${events.deletedAt} IS NULL`))
    .limit(1)
  if (!existing) {
    throw apiError(404, 'eventNotFound')
  }

  const data = await readValidatedJsonBody(event, updateEventSchema)

  const startDate = data.startDate ?? existing.startDate
  const endDate = data.endDate ?? existing.endDate

  if (!validateEventDateRange(startDate, endDate)) {
    throw apiError(400, 'invalidDateRange')
  }

  if (data.visible === false) {
    const [openVote] = await db
      .select({ id: votes.id })
      .from(votes)
      .where(and(eq(votes.eventId, id), eq(votes.open, true)))
      .limit(1)

    if (openVote) {
      throw apiError(409, 'eventHasOpenVote')
    }
  }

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
      return tx.update(events).set(updateData).where(eq(events.id, id)).returning()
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

  return { data: updated }
})
