import { and, eq, sql } from 'drizzle-orm'
import { defineEventHandler, getRouterParam } from 'h3'
import { db } from '#db'
import { events, votes } from '#db/schema'
import { apiError, readValidatedJsonBody } from '#server-utils/apiErrors'
import { emitContentChanged } from '#server-utils/sseManager'
import { createVoteSchema } from '#validation/votes'
import { generateVoteSlug, isVoteSlugConflict } from '#server-utils/slug'
import { writeAuditLog } from '#server-utils/auditLog'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  if (!eventId) throw apiError(400, 'requiredEventId')

  const [parentEvent] = await db
    .select({ id: events.id })
    .from(events)
    .where(eq(events.id, eventId))
    .limit(1)

  if (!parentEvent) {
    throw apiError(404, 'eventNotFound')
  }

  const data = await readValidatedJsonBody(event, createVoteSchema)

  const created = await db
    .transaction(async (tx) => {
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

  return { data: created }
})
