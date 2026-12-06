import { describe, expect, it, vi } from 'vitest'
import { createActiveVoteStreamHandlers, type ActiveVoteStreamData } from '@/utils/activeVoteEvents'

function setup(initial: ActiveVoteStreamData | null = null) {
  let activeVote = initial
  const refresh = vi.fn()
  const setWinnerIds = vi.fn()
  const handlers = createActiveVoteStreamHandlers({
    getActiveVote: () => activeVote,
    setActiveVote: (vote) => {
      activeVote = vote
    },
    setWinnerIds,
    refresh,
  })
  return { handlers, refresh, setWinnerIds, current: () => activeVote }
}

describe('createActiveVoteStreamHandlers', () => {
  // The load at mount may have failed, and a status change sent before the
  // stream subscribed is lost: the first connection reloads too.
  it('reloads the active vote on the first connection', () => {
    const { handlers, refresh, setWinnerIds } = setup()

    handlers.onEvent('connected', { clientId: 'x' })

    expect(refresh).toHaveBeenCalledTimes(1)
    expect(setWinnerIds).toHaveBeenCalledWith([])
  })

  it('reloads it once per reconnection', () => {
    const { handlers, refresh } = setup()

    handlers.onEvent('connected', { clientId: 'x' })
    handlers.onEvent('connected', { clientId: 'y' })

    expect(refresh).toHaveBeenCalledTimes(2)
    // makeSSEClient sends `connected` on every reconnection before calling
    // onReconnect: a second reload there would double every request.
    expect(handlers).not.toHaveProperty('onReconnect')
  })

  it('reloads it when a vote opens or closes', () => {
    const { handlers, refresh, setWinnerIds } = setup()

    handlers.onEvent('vote-status-change', { voteId: 'v1', open: true })

    expect(refresh).toHaveBeenCalledTimes(1)
    expect(setWinnerIds).toHaveBeenCalledWith([])
  })

  it('applies count updates for the active vote only', () => {
    const vote: ActiveVoteStreamData = {
      id: 'v1',
      minimumVotes: null,
      maxWinners: null,
      confettiEnabled: true,
      options: [],
    }
    const { handlers, current } = setup(vote)
    const options = [{ id: 'a', label: 'A', color: null, count: 3, canWin: true }]

    handlers.onEvent('vote-count-update', { voteId: 'other', options })
    expect(current()?.options).toEqual([])

    handlers.onEvent('vote-count-update', { voteId: 'v1', minimumVotes: 2, options })
    expect(current()?.options).toEqual(options)
    expect(current()?.minimumVotes).toBe(2)
  })
})
