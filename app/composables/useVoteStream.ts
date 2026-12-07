import type { MaybeRef } from 'vue'
import type { ApiResponse, PublicVoteWithEventDto } from '~~/shared/types/api'
import { createLiveVoteState, type LiveVoteOption } from '@/utils/liveVoteState'
import { VOTE_REFETCH_SPREAD_MS } from '@/utils/voteEventBus'
import { useVoteEvents } from '@/composables/useVoteEvents'

/** GET /api/events/:eventId/votes/:voteId */
export type VoteStreamVoteResponse = ApiResponse<PublicVoteWithEventDto>

export type VoteStreamOption = LiveVoteOption

export interface UseVoteStreamOptions {
  /**
   * Spread refetches after events over the tab's share of
   * VOTE_REFETCH_SPREAD_MS (default), so a room of phones does not reload at
   * once. The projector turns it off: it is one screen the room watches.
   */
  refetchSpread?: boolean
}

export function useVoteStream(
  voteId?: MaybeRef<string | null>,
  eventId?: MaybeRef<string | null>,
  { refetchSpread = true }: UseVoteStreamOptions = {}
) {
  // Refetches the vote on every (re)connection; see createLiveVoteState.
  const state = createLiveVoteState({
    voteId: () => unref(voteId),
    async fetchVote() {
      const voteIdValue = unref(voteId)
      const eventIdValue = unref(eventId)
      if (!voteIdValue || !eventIdValue) return null
      const res = await $fetch<VoteStreamVoteResponse>(
        `/api/events/${eventIdValue}/votes/${voteIdValue}`
      )
      return res.data
    },
    // Read on each request: `events` is set below, and no event (so no
    // delayed refetch) can arrive before mount.
    refetchDelayMs: () => (refetchSpread ? events.spreadDelay(VOTE_REFETCH_SPREAD_MS) : 0),
  })

  // The tab's shared stream, never filtered by vote: the state itself drops
  // events for other votes.
  const events = useVoteEvents({ onEvent: state.handleEvent })

  // Until the first load resolves a route slug to the real id, every event
  // that names a vote is dropped as another vote's. When a retried load
  // brings the real id, reload once to catch up on what was dropped.
  let mounted = false
  onMounted(() => {
    mounted = true
  })
  watch(
    () => unref(voteId),
    (next, previous) => {
      if (mounted && next && previous && next !== previous) void state.refetch()
    }
  )

  onBeforeUnmount(state.dispose)

  return {
    options: state.options,
    open: state.open,
    settings: state.settings,
    details: state.details,
    winnerIds: state.winnerIds,
    isHidden: state.isHidden,
    lastEvent: state.lastEvent,
    beginSeed: state.beginSeed,
    seed: state.seed,
    refetch: state.refetch,
    isConnected: events.isConnected,
    connectionState: events.connectionState,
    reconnect: events.reconnect,
  }
}
