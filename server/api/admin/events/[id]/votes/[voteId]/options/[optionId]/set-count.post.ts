import { z } from 'zod'
import { and, eq, exists, isNull, sql } from 'drizzle-orm'
import { db } from '#db'
import { events, votes, voteOptions } from '#db/schema'
import { emitVoteCountUpdate } from '#server-utils/voteCountEmitter'

const setCountSchema = z.object({
  count: z.number().int().min(0).max(999_999),
})

export default defineEventHandler(async (event) => {
  const eventId = getRouterParam(event, 'id')
  const optionId = getRouterParam(event, 'optionId')
  const voteId = getRouterParam(event, 'voteId')
  if (!eventId || !optionId || !voteId) {
    throw apiError(400, 'requiredIds')
  }

  const data = await readValidatedJsonBody(event, setCountSchema)

  const [updated] = await db
    .update(voteOptions)
    .set({ count: data.count, version: sql`${voteOptions.version} + 1` })
    .where(
      and(
        eq(voteOptions.id, optionId),
        eq(voteOptions.voteId, voteId),
        isNull(voteOptions.deletedAt),
        exists(
          db
            .select({ id: votes.id })
            .from(votes)
            .innerJoin(events, eq(events.id, votes.eventId))
            .where(
              and(
                eq(votes.id, voteId),
                eq(votes.eventId, eventId),
                eq(votes.open, true),
                isNull(votes.deletedAt),
                isNull(events.deletedAt)
              )
            )
            // Close updates this row: the share lock makes it wait for counts
            // in flight, and a count that starts after it sees open = false.
            .for('share', { of: votes })
        )
      )
    )
    .returning()

  if (!updated) {
    throw apiError(409, 'voteNotOpenOrOptionMissing')
  }

  await emitVoteCountUpdate(voteId)

  return { data: updated }
})
