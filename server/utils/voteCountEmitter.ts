import { and, asc, eq, isNull } from 'drizzle-orm'
import { db } from '../db'
import { votes, voteOptions, events } from '../db/schema'
import { logError } from './logger'
import { emitVoteUpdate } from './sseManager'

const pendingEmits = new Map<string, ReturnType<typeof setTimeout>>()
// Runs can overlap: a new one can start while an older one still awaits its
// query. A run may emit unless a newer run has already settled (emitted, or
// found the vote hidden or deleted), so an older snapshot never goes out after
// a newer one, while a newer run that fails or is still pending does not
// silence an older one.
const lastSettledRun = new Map<string, number>()
const runsInFlight = new Map<string, number>()
let runCounter = 0

export function emitVoteCountUpdate(voteId: string): void {
  const existing = pendingEmits.get(voteId)
  if (existing) clearTimeout(existing)

  pendingEmits.set(
    voteId,
    setTimeout(() => {
      pendingEmits.delete(voteId)
      const run = ++runCounter
      runsInFlight.set(voteId, (runsInFlight.get(voteId) ?? 0) + 1)
      void emitLatestCounts(voteId, run)
        .catch((error: unknown) => {
          logError('sse.voteCountUpdate', error, { voteId })
        })
        .finally(() => {
          const remaining = (runsInFlight.get(voteId) ?? 1) - 1
          if (remaining > 0) {
            runsInFlight.set(voteId, remaining)
            return
          }
          // Nothing in flight: later runs get higher numbers anyway.
          runsInFlight.delete(voteId)
          lastSettledRun.delete(voteId)
        })
    }, 50)
  )
}

async function emitLatestCounts(voteId: string, run: number) {
  // No early return when this instance has no SSE clients: emitVoteUpdate
  // also relays through NOTIFY to the clients of other instances.

  const rows = await db
    .select({
      eventId: votes.eventId,
      minimumVotes: votes.minimumVotes,
      maxWinners: votes.maxWinners,
      confettiEnabled: votes.confettiEnabled,
      optionId: voteOptions.id,
      label: voteOptions.label,
      color: voteOptions.color,
      count: voteOptions.count,
      version: voteOptions.version,
      canWin: voteOptions.canWin,
    })
    .from(votes)
    .innerJoin(events, eq(events.id, votes.eventId))
    .leftJoin(voteOptions, eq(voteOptions.voteId, votes.id))
    .where(
      and(
        eq(votes.id, voteId),
        eq(votes.visible, true),
        isNull(votes.deletedAt),
        eq(events.visible, true),
        isNull(events.deletedAt),
        isNull(voteOptions.deletedAt)
      )
    )
    .orderBy(asc(voteOptions.order))

  if (run < (lastSettledRun.get(voteId) ?? 0)) return
  lastSettledRun.set(voteId, run)
  if (rows.length === 0) return

  const eventId = rows[0]!.eventId
  const minimumVotes = rows[0]!.minimumVotes ?? null
  const maxWinners = rows[0]!.maxWinners ?? null
  const confettiEnabled = rows[0]!.confettiEnabled
  const options = rows
    .filter((r) => r.optionId !== null)
    .map((r) => ({
      id: r.optionId!,
      label: r.label!,
      color: r.color ?? null,
      count: r.count!,
      version: r.version!,
      canWin: r.canWin ?? true,
      thresholdReached: minimumVotes !== null && (r.canWin ?? true) && r.count! >= minimumVotes,
    }))

  emitVoteUpdate({
    type: 'vote-count-update',
    voteId,
    eventId,
    minimumVotes,
    maxWinners,
    confettiEnabled,
    options,
  })
}
