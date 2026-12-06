import type { MaybeRef } from 'vue'
import type { ApiResponse, PublicVoteWithEventDto } from '~~/shared/types/api'
import { createLiveVoteState, type LiveVoteOption } from '@/utils/liveVoteState'

/** GET /api/events/:eventId/votes/:voteId */
export type VoteStreamVoteResponse = ApiResponse<PublicVoteWithEventDto>

export type VoteStreamOption = LiveVoteOption

export function useVoteStream(voteId?: MaybeRef<string | null>, eventId?: MaybeRef<string | null>) {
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
  })

  const { isConnected, connectionState, reconnect } = useSSEConnection({
    url: () => {
      const voteIdValue = unref(voteId)
      return voteIdValue
        ? `/api/sse/votes?voteId=${encodeURIComponent(voteIdValue)}`
        : '/api/sse/votes'
    },
    onEvent: state.handleEvent,
  })

  // The stream filters by id: once a failed first load is retried and the
  // real id replaces the route slug, subscribe again with it. Before mount
  // the first connect reads the URL anyway, so a slug that resolves while
  // the page loads costs no extra request.
  let mounted = false
  onMounted(() => {
    mounted = true
  })
  watch(
    () => unref(voteId),
    (next, previous) => {
      if (mounted && next && previous && next !== previous) reconnect()
    }
  )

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
    isConnected,
    connectionState,
    reconnect,
  }
}
