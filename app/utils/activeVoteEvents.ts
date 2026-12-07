import { createDelayedRefetch } from './delayedRefetch'
import type { VoteBusEvent } from './voteEventBus'
import { createVoteRefetchGuard } from './voteRefetchGuard'

/** What the sync needs from the active vote: its id and its event's id. */
export interface ActiveVoteSyncVote {
  id: string
  event?: { id: string } | null
}

export interface ActiveVoteSyncTarget<T extends ActiveVoteSyncVote> {
  getActiveVote: () => T | null
  setActiveVote: (vote: T | null) => void
  /** Loads /api/votes/active; null when no vote is open. */
  fetchActiveVote: () => Promise<T | null>
  /** After each load: `loaded` is false when the request failed. */
  onSettled: (loaded: boolean) => void
  /** Wait before a reload triggered by an event (the tab's spread); 0 by default. */
  refetchDelayMs?: () => number
}

export interface ActiveVoteSync {
  /** Loads the active vote now; a response older than a later write is dropped. */
  refresh: () => Promise<void>
  /** Bus handler. There is deliberately no onReconnect: `connected` covers it. */
  onEvent: (type: VoteBusEvent, data: unknown) => void
  /** Drops a pending reload and ignores responses still in flight. */
  cancel: () => void
}

/**
 * Keeps the shared active vote in step with the vote stream.
 *
 * - The first `connected` this sync sees reloads at once: the load at mount
 *   may have failed, and an open or close sent before the stream subscribed is
 *   lost. A late subscriber also gets a `connected` from the bus when it joins
 *   a stream already up, and it is treated the same way. Later ones reload
 *   after the tab's spread delay.
 * - An open reloads after the delay. A close needs no request: only one vote
 *   can be open (idx_votes_single_open_global), so it clears the active vote,
 *   and the refetch guard drops any response sent before the close. A close
 *   of a vote this sync does not hold yet (its first load, or the reload after
 *   an open, still in flight) is remembered, and a response sent before it
 *   that shows that vote open reads as no active vote.
 * - `content-changed` reloads only when it concerns the active vote or its
 *   event, or when nothing has loaded yet. An edit never opens a vote.
 * - Counts and winners are not kept: nothing reads them from the active vote.
 */
export function createActiveVoteSync<T extends ActiveVoteSyncVote>(
  target: ActiveVoteSyncTarget<T>
): ActiveVoteSync {
  const guard = createVoteRefetchGuard<'active'>()
  let loaded = false
  let seenConnection = false
  let cancelled = false
  // Closes seen while loads are in flight, by vote id: the sequence number at
  // which each one arrived. Cleared once no load is in flight.
  let closeSeq = 0
  let inFlight = 0
  const closedAt = new Map<string, number>()

  async function refresh() {
    if (cancelled) return
    const ticket = guard.startRefetch()
    const sentAt = closeSeq
    inFlight++
    let vote: T | null
    try {
      vote = await target.fetchActiveVote()
    } catch {
      settleLoad()
      // Keep the last known active vote: the next event or connection retries.
      if (!cancelled) target.onSettled(false)
      return
    }
    // A response sent before that vote closed: it is no longer open.
    if (vote && (closedAt.get(vote.id) ?? -1) > sentAt) vote = null
    settleLoad()
    if (cancelled) return
    loaded = true
    if (guard.accept(ticket, 'active')) target.setActiveVote(vote)
    target.onSettled(true)
  }

  function settleLoad() {
    inFlight--
    if (inFlight === 0) closedAt.clear()
  }

  const delayed = createDelayedRefetch(
    () => void refresh(),
    () => target.refetchDelayMs?.() ?? 0
  )

  function refreshSoon() {
    if (!cancelled) delayed.request()
  }

  function concernsActiveVote(d: Record<string, unknown>): boolean {
    if (!loaded) return true
    const active = target.getActiveVote()
    if (!active) return false
    if (typeof d.voteId === 'string') return d.voteId === active.id
    return typeof d.eventId === 'string' && d.eventId === active.event?.id
  }

  function onEvent(type: VoteBusEvent, data: unknown) {
    if (cancelled) return

    if (type === 'connected') {
      if (seenConnection) {
        refreshSoon()
      } else {
        seenConnection = true
        void refresh()
      }
      return
    }

    if (!data || typeof data !== 'object') return
    const d = data as Record<string, unknown>

    if (type === 'vote-status-change') {
      if (d.open === true) {
        if (typeof d.voteId === 'string') closedAt.delete(d.voteId)
        refreshSoon()
      } else if (d.open === false && typeof d.voteId === 'string') {
        if (d.voteId === target.getActiveVote()?.id) {
          // Only for the active vote: a visibility change of a closed vote (the
          // vote or event PATCH) also sends `open: false`, and must not drop a
          // load in flight that holds the open one.
          guard.markPushed('active')
          target.setActiveVote(null)
        } else if (inFlight > 0) {
          // Not held yet: a load in flight may still show it open.
          closedAt.set(d.voteId, ++closeSeq)
        } else if (!loaded) {
          // Nothing has loaded (the first load failed): the page may still
          // show a server-rendered copy of this vote, so try again.
          refreshSoon()
        }
      }
    } else if (type === 'content-changed') {
      if (concernsActiveVote(d)) refreshSoon()
    }
    // vote-count-update and vote-closed: nothing here reads counts or winners.
  }

  function cancel() {
    cancelled = true
    delayed.cancel()
  }

  return { refresh, onEvent, cancel }
}
