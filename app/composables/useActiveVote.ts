import type { ApiResponse, PublicVoteWithEventDto } from '~~/shared/types/api'
import { createActiveVoteStreamHandlers } from '@/utils/activeVoteEvents'

/** GET /api/votes/active, when a vote is open. */
export type ActiveVoteData = PublicVoteWithEventDto

// Module-level singleton for the SSE connection.
// Only accessed inside onMounted (client-only), so safe in SSR environments.
let _sseClient: ReturnType<typeof makeSSEClient> | null = null
let _subscribers = 0

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    _sseClient?.disconnect()
    _sseClient = null
    _subscribers = 0
  })
}

export function useActiveVote() {
  // useState is SSR-safe: scoped per request on server, shared on client
  const activeVote = useState<ActiveVoteData | null>('active-vote', () => null)
  const isLoading = useState<boolean>('active-vote-loading', () => true)
  const winnerIds = useState<string[]>('active-vote-winner-ids', () => [])

  async function refresh() {
    try {
      const { data } = await $fetch<ApiResponse<ActiveVoteData | null>>('/api/votes/active')
      activeVote.value = data
    } catch {
      // Keep the last known active vote: the next event or reconnection retries.
    } finally {
      isLoading.value = false
    }
  }

  onMounted(() => {
    _subscribers++
    if (_subscribers === 1) {
      // Loaded here without waiting for the stream; every connection, the
      // first one included, reloads it again (see activeVoteEvents.ts).
      refresh()

      _sseClient = makeSSEClient({
        url: '/api/sse/votes',
        ...createActiveVoteStreamHandlers({
          getActiveVote: () => activeVote.value,
          setActiveVote: (vote) => {
            activeVote.value = vote
          },
          setWinnerIds: (ids) => {
            winnerIds.value = ids
          },
          refresh,
        }),
      })

      _sseClient.connect()
    }
  })

  onBeforeUnmount(() => {
    _subscribers--
    if (_subscribers === 0) {
      _sseClient?.disconnect()
      _sseClient = null
    }
  })

  return { activeVote, isLoading, refresh, winnerIds }
}
