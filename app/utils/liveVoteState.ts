import { ref, type Ref } from 'vue'
import type { SSEEvent, VoteCountUpdateEvent } from '~~/shared/types/sseEvents'
import { mergeOptionsByVersion } from '~~/shared/utils/optionVersions'
import { createVoteRefetchGuard } from './voteRefetchGuard'

// The public vote GET has no thresholdReached; SSE count updates do.
export type LiveVoteOption = Omit<VoteCountUpdateEvent['options'][number], 'thresholdReached'> & {
  thresholdReached?: boolean
}

export interface LiveVoteSettings {
  minimumVotes: number | null
  maxWinners: number | null
  confettiEnabled: boolean
}

export interface LiveVoteDetails {
  name: string
  slug: string
  event: { id: string; slug: string; name: string } | null
}

/** One vote as the public GET returns it. */
export interface LiveVoteSnapshot extends LiveVoteSettings, LiveVoteDetails {
  open: boolean
  options: LiveVoteOption[]
}

export interface LiveVoteStateOptions {
  /** The watched vote's id; events for other votes are ignored. */
  voteId: () => string | null | undefined
  /** Loads the vote; null when it cannot be fetched yet (no ids). */
  fetchVote: () => Promise<LiveVoteSnapshot | null>
}

type GuardedField = 'open' | 'settings' | 'details'

/**
 * Live state of one public vote: counts merge by option version, and the
 * other fields go through createVoteRefetchGuard so a slow refetch never
 * undoes a newer push (a vote shown open again after it closed).
 */
export function createLiveVoteState(opts: LiveVoteStateOptions) {
  const options = ref<LiveVoteOption[]>([]) as Ref<LiveVoteOption[]>
  const open = ref<boolean | null>(null)
  const settings = ref<LiveVoteSettings | null>(null)
  const details = ref<LiveVoteDetails | null>(null)
  const winnerIds = ref<string[]>([])
  const lastEvent = ref<SSEEvent | null>(null)
  const isHidden = ref(false)

  const guard = createVoteRefetchGuard<GuardedField>()

  function apply(ticket: number, snapshot: LiveVoteSnapshot) {
    options.value = mergeOptionsByVersion(options.value, snapshot.options)
    if (guard.accept(ticket, 'open')) open.value = snapshot.open
    if (guard.accept(ticket, 'settings')) {
      settings.value = {
        minimumVotes: snapshot.minimumVotes ?? null,
        maxWinners: snapshot.maxWinners ?? null,
        confettiEnabled: snapshot.confettiEnabled,
      }
    }
    if (guard.accept(ticket, 'details')) {
      details.value = { name: snapshot.name, slug: snapshot.slug, event: snapshot.event ?? null }
    }
  }

  /**
   * Call right before the caller loads the vote itself (a retry); pass the
   * ticket to seed() so a push that lands while that request is in flight
   * wins over its response.
   */
  function beginSeed(): number {
    return guard.startRefetch()
  }

  /**
   * Data the caller already loaded (SSR or a client fetch). Without a ticket
   * from beginSeed() it counts as loaded now, which only holds when no push
   * can have arrived since the request went out (before the stream connects).
   */
  function seed(snapshot: LiveVoteSnapshot, ticket: number = guard.startRefetch()) {
    apply(ticket, snapshot)
  }

  async function refetch() {
    const ticket = guard.startRefetch()
    try {
      const snapshot = await opts.fetchVote()
      if (snapshot) apply(ticket, snapshot)
    } catch {
      // Best effort: the next event or reconnection syncs again.
    }
  }

  function isOtherVote(data: { voteId?: unknown }) {
    const current = opts.voteId()
    return Boolean(current && typeof data.voteId === 'string' && data.voteId !== current)
  }

  function handleEvent(type: string, data: unknown) {
    // Every connection refetches, the first one too: the page loads the vote
    // before the stream subscribes, and events sent in between (or while the
    // stream was down) are lost. The guard keeps a stale response from
    // undoing a push that lands first.
    if (type === 'connected') {
      winnerIds.value = []
      void refetch()
      return
    }

    if (!data || typeof data !== 'object') return
    const event = data as SSEEvent
    if (isOtherVote(data as { voteId?: unknown })) return

    if (type === 'vote-count-update') {
      const d = data as VoteCountUpdateEvent
      if (!Array.isArray(d.options)) return
      lastEvent.value = d
      options.value = mergeOptionsByVersion(options.value, d.options)
      settings.value = {
        minimumVotes: d.minimumVotes ?? null,
        maxWinners: d.maxWinners ?? null,
        confettiEnabled: d.confettiEnabled ?? true,
      }
      guard.markPushed('settings')
    } else if (type === 'vote-status-change') {
      const d = data as SSEEvent & { open?: unknown; visible?: unknown }
      if (typeof d.open === 'boolean') {
        open.value = d.open
        guard.markPushed('open')
        if (d.open) winnerIds.value = []
      }
      if (d.visible === false) isHidden.value = true
      lastEvent.value = d
    } else if (type === 'vote-closed') {
      const d = data as SSEEvent & {
        winnerIds?: unknown
        minimumVotes?: number | null
        maxWinners?: number | null
        confettiEnabled?: boolean
      }
      lastEvent.value = d
      open.value = false
      guard.markPushed('open')
      if (typeof d.confettiEnabled === 'boolean') {
        settings.value = {
          minimumVotes: d.minimumVotes ?? null,
          maxWinners: d.maxWinners ?? null,
          confettiEnabled: d.confettiEnabled,
        }
        guard.markPushed('settings')
      }
      winnerIds.value = Array.isArray(d.winnerIds) ? (d.winnerIds as string[]) : []
      // The final tally next to the winners must not depend on the last
      // debounced count update having arrived.
      void refetch()
    } else if (type === 'content-changed') {
      lastEvent.value = event
      void refetch()
    }
  }

  return {
    options,
    open,
    settings,
    details,
    winnerIds,
    lastEvent,
    isHidden,
    beginSeed,
    seed,
    refetch,
    handleEvent,
  }
}
