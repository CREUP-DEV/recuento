import type { SSEEventHandler } from '@/composables/useSSEConnection'

export interface ActiveVoteStreamOption {
  id: string
  label: string
  color: string | null
  count: number
  canWin: boolean
}

export interface ActiveVoteStreamData {
  id: string
  minimumVotes: number | null
  maxWinners: number | null
  confettiEnabled: boolean
  options: ActiveVoteStreamOption[]
}

export interface ActiveVoteStreamTarget<T extends ActiveVoteStreamData> {
  getActiveVote: () => T | null
  setActiveVote: (vote: T) => void
  setWinnerIds: (ids: string[]) => void
  /** Reloads /api/votes/active. */
  refresh: () => unknown
}

/**
 * SSE handlers for the shared active-vote stream. Every `connected` reloads
 * the active vote, the first one too: the load at mount may have failed (a
 * deploy, a network blip) and nothing else would retry it, and a status
 * change sent before the stream subscribed is lost, like any event sent while
 * it was down. `connected` also arrives on every reconnection, so there is no
 * separate onReconnect reload.
 */
export function createActiveVoteStreamHandlers<T extends ActiveVoteStreamData>(
  target: ActiveVoteStreamTarget<T>
): { onEvent: SSEEventHandler } {
  const onEvent: SSEEventHandler = (type, data) => {
    if (!data || typeof data !== 'object') return
    const d = data as Record<string, unknown>
    const activeVote = target.getActiveVote()

    if (type === 'connected') {
      target.setWinnerIds([])
      void target.refresh()
    } else if (type === 'vote-count-update') {
      if (!activeVote || d.voteId !== activeVote.id) return
      if (!Array.isArray(d.options)) return
      target.setActiveVote({
        ...activeVote,
        minimumVotes: (d.minimumVotes as number | null) ?? null,
        maxWinners: (d.maxWinners as number | null) ?? null,
        confettiEnabled: (d.confettiEnabled as boolean) ?? true,
        options: d.options as ActiveVoteStreamOption[],
      })
    } else if (type === 'vote-status-change') {
      if (d.open === true) target.setWinnerIds([])
      void target.refresh()
    } else if (type === 'content-changed') {
      void target.refresh()
    } else if (type === 'vote-closed') {
      if (!activeVote || d.voteId !== activeVote.id) return
      target.setWinnerIds(Array.isArray(d.winnerIds) ? (d.winnerIds as string[]) : [])
    }
  }

  return { onEvent }
}
