import type { ApiResponse, PublicVoteWithEventDto } from '~~/shared/types/api'
import { getVoteEventBus, subscribeToVoteEvents } from '@/composables/useVoteEvents'
import { createActiveVoteSync, type ActiveVoteSync } from '@/utils/activeVoteEvents'
import { VOTE_REFETCH_SPREAD_MS } from '@/utils/voteEventBus'

/** GET /api/votes/active, when a vote is open. */
export type ActiveVoteData = PublicVoteWithEventDto

// Module-level singleton: one sync on the tab's shared vote stream, however
// many components read the active vote. Only touched in onMounted and
// onBeforeUnmount, so never on the server.
let _sync: ActiveVoteSync | null = null
let _unsubscribe: (() => void) | null = null
let _subscribers = 0

function stopSync() {
  _unsubscribe?.()
  _unsubscribe = null
  _sync?.cancel()
  _sync = null
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    stopSync()
    _subscribers = 0
  })
}

export function useActiveVote() {
  // useState is SSR-safe: scoped per request on server, shared on client
  const activeVote = useState<ActiveVoteData | null>('active-vote', () => null)
  const isLoading = useState<boolean>('active-vote-loading', () => true)
  // A load succeeded while the sync runs, so activeVote is live. The home page
  // shows its own SSR data until then.
  const hasLoaded = useState<boolean>('active-vote-loaded', () => false)

  function refresh(): Promise<void> {
    return _sync?.refresh() ?? Promise.resolve()
  }

  onMounted(() => {
    _subscribers++
    if (_subscribers !== 1) return

    _sync = createActiveVoteSync<ActiveVoteData>({
      getActiveVote: () => activeVote.value,
      setActiveVote: (vote) => {
        activeVote.value = vote
      },
      fetchActiveVote: async () =>
        (await $fetch<ApiResponse<ActiveVoteData | null>>('/api/votes/active')).data,
      onSettled: (loaded) => {
        isLoading.value = false
        if (loaded) hasLoaded.value = true
      },
      refetchDelayMs: () => getVoteEventBus().spreadDelay(VOTE_REFETCH_SPREAD_MS),
    })
    // Loaded at once, without waiting for the stream: when the server refuses
    // the stream (429), this is the only load. The first connection reloads
    // again (see activeVoteEvents.ts).
    void _sync.refresh()
    _unsubscribe = subscribeToVoteEvents(_sync)
  })

  onBeforeUnmount(() => {
    _subscribers--
    if (_subscribers !== 0) return
    stopSync()
    // Nothing keeps it up to date any more (the projector has no header).
    hasLoaded.value = false
  })

  return { activeVote, isLoading, hasLoaded, refresh }
}
