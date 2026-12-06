import { and, eq, isNull } from 'drizzle-orm'
import { defineEventHandler, getRouterParam, sendNoContent } from 'h3'
import { db } from '#db'
import { events, votes } from '#db/schema'
import { apiError } from '#server-utils/apiErrors'
import { emitContentChanged, emitVoteStatusChange } from '#server-utils/sseManager'
import { writeAuditLog } from '#server-utils/auditLog'

export default defineEventHandler(async (event) => {
  const id = getRouterParam(event, 'id')
  if (!id) throw apiError(400, 'requiredId')

  const [openVote] = await db
    .select({
      id: votes.id,
      eventId: votes.eventId,
      startedAt: votes.startedAt,
    })
    .from(votes)
    .where(and(eq(votes.eventId, id), eq(votes.open, true)))
    .limit(1)

  const [deleted] = await db
    .update(events)
    .set({ visible: false, deletedAt: new Date() })
    .where(and(eq(events.id, id), isNull(events.deletedAt)))
    .returning()

  if (!deleted) {
    throw apiError(404, 'eventNotFound')
  }

  await db
    .update(votes)
    .set({ visible: false, open: false, deletedAt: new Date() })
    .where(eq(votes.eventId, id))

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

  return sendNoContent(event, 204)
})
