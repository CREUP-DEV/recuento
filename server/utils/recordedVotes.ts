import { and, eq, gt, isNull } from 'drizzle-orm'
import type { db } from '#db'
import { voteOptions } from '#db/schema'

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]

/**
 * Whether any option of the vote holds votes. Counts only change while the
 * vote is open, so the answer lasts for the transaction once it has locked the
 * vote row and seen it closed. Ask after taking that lock, in a statement of
 * its own: a subquery in the locking one could miss counts stored while it
 * waited.
 */
export async function hasRecordedVotes(tx: Transaction, voteId: string) {
  const [counted] = await tx
    .select({ countedOptionId: voteOptions.id })
    .from(voteOptions)
    .where(
      and(eq(voteOptions.voteId, voteId), isNull(voteOptions.deletedAt), gt(voteOptions.count, 0))
    )
    .limit(1)
  return counted !== undefined
}
