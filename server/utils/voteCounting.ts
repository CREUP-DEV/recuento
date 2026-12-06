import type { H3Event } from 'h3'
import { and, eq, exists, isNull, sql, type SQL } from 'drizzle-orm'
import { QueryBuilder } from 'drizzle-orm/pg-core'
import { db } from '#db'
import { events, votes, voteOptions } from '#db/schema'
import { apiError } from './apiErrors'
import { writeAuditLog } from './auditLog'
import { emitVoteCountUpdate } from './voteCountEmitter'

export interface OptionRef {
  eventId: string
  voteId: string
  optionId: string
}

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
type Executor = typeof db | Transaction

const queryBuilder = new QueryBuilder()

/**
 * Matches only while the vote is open and neither the vote nor its event is
 * deleted. Close updates the vote row: the share lock makes it wait for counts
 * in flight, and a count that starts after it sees open = false.
 */
export function openVoteGuard({ eventId, voteId }: Omit<OptionRef, 'optionId'>): SQL {
  return exists(
    queryBuilder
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
      .for('share', { of: votes })
  )
}

/**
 * The only way a count changes: sets it on an option of an open vote and bumps
 * its version. Returns the updated row, or null when the vote is not open or
 * the option is not part of it.
 */
export async function updateOptionCountIfOpen(
  executor: Executor,
  ref: OptionRef,
  count: SQL | number
) {
  const [updated] = await executor
    .update(voteOptions)
    .set({ count, version: sql`${voteOptions.version} + 1` })
    .where(
      and(
        eq(voteOptions.id, ref.optionId),
        eq(voteOptions.voteId, ref.voteId),
        isNull(voteOptions.deletedAt),
        openVoteGuard(ref)
      )
    )
    .returning()

  return updated ?? null
}

export type CountChange = 'increment' | 'decrement'

const COUNT_CHANGES: Record<CountChange, SQL> = {
  increment: sql`${voteOptions.count} + 1`,
  decrement: sql`GREATEST(${voteOptions.count} - 1, 0)`,
}

/** +1/-1 from the admin panel. Never audited: one row per click is noise. */
export async function changeOptionCount(ref: OptionRef, change: CountChange) {
  const updated = await updateOptionCountIfOpen(db, ref, COUNT_CHANGES[change])
  if (!updated) throw apiError(409, 'voteNotOpenOrOptionMissing')

  emitVoteCountUpdate(ref.voteId)
  return updated
}

/** Sets the final count by hand; audited with the count it replaced. */
export async function setOptionCount(event: H3Event, ref: OptionRef, count: number) {
  const result = await db.transaction(async (tx) => {
    // Lock the vote before the option, the order the guarded update uses, so
    // this never deadlocks with an increment and a pending close.
    await tx.select({ id: votes.id }).from(votes).where(eq(votes.id, ref.voteId)).for('share')
    const [previous] = await tx
      .select({ count: voteOptions.count })
      .from(voteOptions)
      .where(
        and(
          eq(voteOptions.id, ref.optionId),
          eq(voteOptions.voteId, ref.voteId),
          isNull(voteOptions.deletedAt)
        )
      )
      .for('update')

    const updated = await updateOptionCountIfOpen(tx, ref, count)
    return updated ? { updated, previousCount: previous?.count ?? null } : null
  })

  if (!result) throw apiError(409, 'voteNotOpenOrOptionMissing')

  emitVoteCountUpdate(ref.voteId)
  await writeAuditLog(event, {
    action: 'option.set_count',
    targetType: 'option',
    targetId: ref.optionId,
    before: { count: result.previousCount },
    after: { count: result.updated.count, version: result.updated.version },
  })

  return result.updated
}
