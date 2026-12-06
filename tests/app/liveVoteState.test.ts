import { describe, expect, it, vi } from 'vitest'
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
function setup() {
  const requests: ReturnType<typeof deferred<LiveVoteSnapshot>>[] = []
  const fetchVote = vi.fn(() => {
    const request = deferred<LiveVoteSnapshot>()
    requests.push(request)
    return request.promise
  })
  const state = createLiveVoteState({ voteId: () => 'v1', fetchVote })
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
