import { defineEventHandler, getRouterParam } from 'h3'
import { eq, and, isNull, or } from 'drizzle-orm'
import { db } from '#db'
import { events, voteOptions, votes } from '#db/schema'
import { toPublicEvent, toPublicVote } from '#server-utils/publicDtos'
import { apiError } from '#server-utils/apiErrors'

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'eventId')
  const voteId = getRouterParam(event, 'voteId')
  if (!eventId || !voteId) {
    throw apiError(400, 'requiredIds')
  }

  const parentEvent = await db.query.events.findFirst({
    where: and(
      or(eq(events.id, eventId), eq(events.slug, eventId)),
      eq(events.visible, true),
      isNull(events.deletedAt)
    ),
  })

  if (!parentEvent) {
    throw apiError(404, 'voteNotFound')
  }

  const vote = await db.query.votes.findFirst({
    where: and(
      eq(votes.eventId, parentEvent.id),
      or(eq(votes.id, voteId), eq(votes.slug, voteId)),
      eq(votes.visible, true),
      isNull(votes.deletedAt)
    ),
    with: {
      event: true,
      options: {
        where: isNull(voteOptions.deletedAt),
        orderBy: (o, { asc }) => [asc(o.order)],
      },
    },
  })

  if (!vote || !vote.event?.visible || vote.event.deletedAt) {
    throw apiError(404, 'voteNotFound')
  }

  return {
    data: {
      ...toPublicVote(vote, vote.options),
      event: toPublicEvent(vote.event),
    },
  }
})
