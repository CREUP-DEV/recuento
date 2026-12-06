import { and, asc, count, inArray, isNull } from 'drizzle-orm'
import { defineEventHandler } from 'h3'
import { db } from '#db'
import { events, votes } from '#db/schema'

export default defineEventHandler(async () => {
  const allEvents = await db
    .select()
    .from(events)
    .where(isNull(events.deletedAt))
    .orderBy(asc(events.order), asc(events.startDate))

  const eventIds = allEvents.map((e) => e.id)

  // The list only shows how many votes each event has.
  const voteCounts =
    eventIds.length > 0
      ? await db
          .select({ eventId: votes.eventId, votesCount: count() })
          .from(votes)
          .where(and(inArray(votes.eventId, eventIds), isNull(votes.deletedAt)))
          .groupBy(votes.eventId)
      : []

  const votesCountByEvent = new Map(voteCounts.map((row) => [row.eventId, row.votesCount]))

  return {
    data: allEvents.map((e) => ({
      ...e,
      votesCount: votesCountByEvent.get(e.id) ?? 0,
    })),
    meta: { total: allEvents.length },
  }
})
