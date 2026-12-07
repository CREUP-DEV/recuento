import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLiveVoteState, type LiveVoteSnapshot } from '@/utils/liveVoteState'
import { createVoteRefetchGuard } from '@/utils/voteRefetchGuard'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

function snapshot(overrides: Partial<LiveVoteSnapshot> = {}): LiveVoteSnapshot {
  return {
    name: 'Vote',
    slug: 'vote',
    event: { id: 'e1', slug: 'event', name: 'Event' },
    open: true,
    minimumVotes: null,
    maxWinners: null,
    confettiEnabled: true,
    options: [{ id: 'a', label: 'A', color: null, count: 1, version: 1, canWin: true }],
    ...overrides,
  }
}

/** A state whose refetches resolve only when the test says so. */
function setup(refetchDelayMs?: () => number) {
  const requests: ReturnType<typeof deferred<LiveVoteSnapshot>>[] = []
  const fetchVote = vi.fn(() => {
    const request = deferred<LiveVoteSnapshot>()
    requests.push(request)
    return request.promise
  })
  const state = createLiveVoteState({ voteId: () => 'v1', fetchVote, refetchDelayMs })
  return { state, fetchVote, requests }
}

describe('createVoteRefetchGuard', () => {
  it('rejects a response sent before a push to the same field', () => {
    const guard = createVoteRefetchGuard<'open' | 'settings'>()
    const ticket = guard.startRefetch()
    guard.markPushed('open')

    expect(guard.accept(ticket, 'open')).toBe(false)
    // A push to another field does not block this one.
    expect(guard.accept(ticket, 'settings')).toBe(true)
  })

  it('accepts a response sent after the push', () => {
    const guard = createVoteRefetchGuard<'open'>()
    guard.markPushed('open')

    expect(guard.accept(guard.startRefetch(), 'open')).toBe(true)
  })

  it('lets an older response not overwrite a newer one that landed first', () => {
    const guard = createVoteRefetchGuard<'open'>()
    const older = guard.startRefetch()
    const newer = guard.startRefetch()

    expect(guard.accept(newer, 'open')).toBe(true)
    expect(guard.accept(older, 'open')).toBe(false)
  })

  it('accepts responses landing in the order they were sent', () => {
    const guard = createVoteRefetchGuard<'open'>()
    const first = guard.startRefetch()
    const second = guard.startRefetch()

    expect(guard.accept(first, 'open')).toBe(true)
    expect(guard.accept(second, 'open')).toBe(true)
  })
})

describe('createLiveVoteState', () => {
  it('keeps a vote closed when a refetch sent before the close lands after it', async () => {
    const { state, requests } = setup()
    state.seed(snapshot({ open: true }))

    state.handleEvent('connected', {})
    state.handleEvent('connected', {}) // reconnection: refetch in flight
    state.handleEvent('vote-status-change', { voteId: 'v1', open: false, visible: true })
    requests.at(-1)!.resolve(snapshot({ open: true }))
    await tick()

    expect(state.open.value).toBe(false)
  })

  it('keeps settings pushed while a refetch was in flight', async () => {
    const { state, requests } = setup()
    state.seed(snapshot({ minimumVotes: 3 }))

    state.handleEvent('content-changed', { scope: 'vote', voteId: 'v1' })
    state.handleEvent('vote-count-update', {
      voteId: 'v1',
      minimumVotes: 10,
      maxWinners: 2,
      confettiEnabled: false,
      options: [{ id: 'a', label: 'A', color: null, count: 2, version: 2, canWin: true }],
    })
    requests[0]!.resolve(snapshot({ minimumVotes: 3 }))
    await tick()

    expect(state.settings.value).toEqual({
      minimumVotes: 10,
      maxWinners: 2,
      confettiEnabled: false,
    })
    expect(state.options.value[0]!.count).toBe(2)
  })

  it('still restores the open state on reconnect while counts keep arriving', async () => {
    const { state, requests } = setup()
    state.seed(snapshot({ open: false }))

    state.handleEvent('connected', {})
    state.handleEvent('connected', {})
    state.handleEvent('vote-count-update', {
      voteId: 'v1',
      minimumVotes: null,
      maxWinners: null,
      confettiEnabled: true,
      options: [{ id: 'a', label: 'A', color: null, count: 5, version: 5, canWin: true }],
    })
    requests.at(-1)!.resolve(snapshot({ open: true }))
    await tick()

    expect(state.open.value).toBe(true)
  })

  it('applies the final refetch after vote-closed', async () => {
    const { state, requests } = setup()
    state.seed(snapshot({ open: true }))

    state.handleEvent('vote-closed', {
      voteId: 'v1',
      winnerIds: ['a'],
      minimumVotes: null,
      maxWinners: null,
      confettiEnabled: true,
    })
    expect(state.open.value).toBe(false)

    requests[0]!.resolve(
      snapshot({
        open: false,
        options: [{ id: 'a', label: 'A', color: null, count: 9, version: 9, canWin: true }],
      })
    )
    await tick()

    expect(state.options.value[0]!.count).toBe(9)
    expect(state.winnerIds.value).toEqual(['a'])
  })

  // The page loads the vote before the stream subscribes; an open or close
  // sent in between reaches no one, so the first connection refetches too.
  it('refetches on every connection, the first one included', () => {
    const { state, fetchVote } = setup()
    state.seed(snapshot())

    state.handleEvent('connected', {})
    expect(fetchVote).toHaveBeenCalledTimes(1)

    state.handleEvent('connected', {})
    expect(fetchVote).toHaveBeenCalledTimes(2)
  })

  it('picks up a close missed between the first load and the first connection', async () => {
    const { state, requests } = setup()
    state.seed(snapshot({ open: true }))

    state.handleEvent('connected', {})
    requests[0]!.resolve(snapshot({ open: false }))
    await tick()

    expect(state.open.value).toBe(false)
  })

  it('keeps a close pushed while the first-connection refetch is in flight', async () => {
    const { state, requests } = setup()
    state.seed(snapshot({ open: true }))

    state.handleEvent('connected', {})
    state.handleEvent('vote-status-change', { voteId: 'v1', open: false })
    requests[0]!.resolve(snapshot({ open: true }))
    await tick()

    expect(state.open.value).toBe(false)
  })

  // A retry after a failed first load runs while the stream is live.
  it('keeps a close pushed while a retried load is in flight', () => {
    const { state } = setup()
    const ticket = state.beginSeed()

    state.handleEvent('vote-status-change', { voteId: 'v1', open: false })
    state.seed(snapshot({ open: true, name: 'Loaded' }), ticket)

    expect(state.open.value).toBe(false)
    // Fields no push touched still come from the response.
    expect(state.details.value?.name).toBe('Loaded')
  })

  it('seeds without a ticket as loaded now', () => {
    const { state } = setup()

    state.handleEvent('vote-status-change', { voteId: 'v1', open: false })
    state.seed(snapshot({ open: true }))

    expect(state.open.value).toBe(true)
  })

  it('ignores events for another vote', () => {
    const { state } = setup()
    state.seed(snapshot({ open: true }))

    state.handleEvent('vote-status-change', { voteId: 'other', open: false, visible: false })

    expect(state.open.value).toBe(true)
    expect(state.isHidden.value).toBe(false)
  })

  it('keeps the last data when a refetch fails', async () => {
    const { state, requests } = setup()
    state.seed(snapshot({ name: 'Kept' }))

    state.handleEvent('content-changed', { scope: 'vote', voteId: 'v1' })
    requests[0]!.reject(new Error('offline'))
    await tick()

    expect(state.details.value?.name).toBe('Kept')
    expect(state.open.value).toBe(true)
  })
})

// Public pages spread refetches over the tab's share of a second, so a room
// of phones does not send the same GET at once.
describe('createLiveVoteState with a refetch delay', () => {
  const DELAY = 500

  afterEach(() => {
    vi.useRealTimers()
  })

  function delayed() {
    vi.useFakeTimers()
    return setup(() => DELAY)
  }

  it('refetches at once on the first connection', () => {
    const { state, fetchVote } = delayed()
    state.seed(snapshot())

    state.handleEvent('connected', { timestamp: 1 })

    expect(fetchVote).toHaveBeenCalledTimes(1)
  })

  // A page that subscribes while the stream is already up gets the last
  // `connected` again from the bus; it closes the same gap since the load.
  it('refetches at once on a replayed first connection', () => {
    const { state, fetchVote } = delayed()
    state.seed(snapshot())

    state.handleEvent('connected', { timestamp: 1, replay: true })

    expect(fetchVote).toHaveBeenCalledTimes(1)
  })

  it('waits before refetching on a later connection, a close or an edit', async () => {
    const { state, fetchVote } = delayed()
    state.seed(snapshot())
    state.handleEvent('connected', {})
    expect(fetchVote).toHaveBeenCalledTimes(1)

    state.handleEvent('connected', {})
    expect(fetchVote).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(DELAY)
    expect(fetchVote).toHaveBeenCalledTimes(2)

    state.handleEvent('vote-closed', { voteId: 'v1', winnerIds: [], confettiEnabled: true })
    expect(fetchVote).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(DELAY)
    expect(fetchVote).toHaveBeenCalledTimes(3)

    state.handleEvent('content-changed', { scope: 'vote', eventId: 'e1', voteId: 'v1' })
    expect(fetchVote).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(DELAY)
    expect(fetchVote).toHaveBeenCalledTimes(4)
  })

  it('merges triggers during the wait into one refetch', async () => {
    const { state, fetchVote } = delayed()
    state.seed(snapshot())
    state.handleEvent('connected', {})

    state.handleEvent('connected', {})
    state.handleEvent('content-changed', { scope: 'options', eventId: 'e1', voteId: 'v1' })
    state.handleEvent('vote-closed', { voteId: 'v1', winnerIds: [], confettiEnabled: true })
    await vi.advanceTimersByTimeAsync(DELAY * 3)

    expect(fetchVote).toHaveBeenCalledTimes(2)
  })

  // The push applies at once; the wait only delays the reload of the tally.
  it('applies a close pushed during the wait at once', async () => {
    const { state, requests } = delayed()
    state.seed(snapshot({ open: true }))
    state.handleEvent('connected', {})
    requests[0]!.resolve(snapshot({ open: true }))
    await vi.advanceTimersByTimeAsync(0)

    state.handleEvent('connected', {})
    state.handleEvent('vote-status-change', { voteId: 'v1', open: false, visible: true })
    expect(state.open.value).toBe(false)

    await vi.advanceTimersByTimeAsync(DELAY)
    requests[1]!.resolve(
      snapshot({
        open: false,
        options: [{ id: 'a', label: 'A', color: null, count: 7, version: 7, canWin: true }],
      })
    )
    await vi.advanceTimersByTimeAsync(0)

    expect(state.open.value).toBe(false)
    expect(state.options.value[0]!.count).toBe(7)
  })

  it('keeps a close pushed while the delayed refetch is in flight', async () => {
    const { state, requests } = delayed()
    state.seed(snapshot({ open: true }))
    state.handleEvent('connected', {})
    state.handleEvent('connected', {})
    await vi.advanceTimersByTimeAsync(DELAY)
    expect(requests).toHaveLength(2)

    state.handleEvent('vote-status-change', { voteId: 'v1', open: false, visible: true })
    requests[1]!.resolve(snapshot({ open: true }))
    requests[0]!.resolve(snapshot({ open: true }))
    await vi.advanceTimersByTimeAsync(0)

    expect(state.open.value).toBe(false)
  })

  it('ignores an edit of another event once the vote is loaded', async () => {
    const { state, fetchVote } = delayed()
    state.seed(snapshot())

    state.handleEvent('content-changed', { scope: 'event', eventId: 'other' })
    state.handleEvent('content-changed', { scope: 'events', eventId: 'other' })
    await vi.advanceTimersByTimeAsync(DELAY)

    expect(fetchVote).not.toHaveBeenCalled()
    expect(state.lastEvent.value).toBeNull()
  })

  it('refetches on an edit of its own event', async () => {
    const { state, fetchVote } = delayed()
    state.seed(snapshot())

    state.handleEvent('content-changed', { scope: 'event', eventId: 'e1' })
    await vi.advanceTimersByTimeAsync(DELAY)

    expect(fetchVote).toHaveBeenCalledTimes(1)
  })

  it('refetches on an edit with no event id', async () => {
    const { state, fetchVote } = delayed()
    state.seed(snapshot())

    state.handleEvent('content-changed', { scope: 'events' })
    await vi.advanceTimersByTimeAsync(DELAY)

    expect(fetchVote).toHaveBeenCalledTimes(1)
  })

  // A failed first load leaves the event unknown: any edit may be the one
  // that makes the vote loadable.
  it('refetches on an edit of any event before the vote has loaded', async () => {
    const { state, fetchVote } = delayed()

    state.handleEvent('content-changed', { scope: 'event', eventId: 'other' })
    await vi.advanceTimersByTimeAsync(DELAY)

    expect(fetchVote).toHaveBeenCalledTimes(1)
  })

  it('refetches on any edit when the loaded vote has no event', async () => {
    const { state, fetchVote } = delayed()
    state.seed(snapshot({ event: null }))

    state.handleEvent('content-changed', { scope: 'event', eventId: 'other' })
    await vi.advanceTimersByTimeAsync(DELAY)

    expect(fetchVote).toHaveBeenCalledTimes(1)
  })

  it('drops a pending refetch and later events once disposed', async () => {
    const { state, fetchVote } = delayed()
    state.seed(snapshot({ open: true }))
    state.handleEvent('connected', {})
    state.handleEvent('connected', {})

    state.dispose()
    await vi.advanceTimersByTimeAsync(DELAY)
    state.handleEvent('vote-status-change', { voteId: 'v1', open: false, visible: true })
    state.handleEvent('connected', {})
    await vi.advanceTimersByTimeAsync(DELAY)

    expect(fetchVote).toHaveBeenCalledTimes(1)
    expect(state.open.value).toBe(true)
  })

  it('ignores a response that lands after dispose', async () => {
    const { state, requests } = delayed()
    state.seed(snapshot({ name: 'Kept' }))
    state.handleEvent('connected', {})

    state.dispose()
    requests[0]!.resolve(snapshot({ name: 'Late' }))
    await vi.advanceTimersByTimeAsync(0)

    expect(state.details.value?.name).toBe('Kept')
  })
})
