import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { UseSSEConnectionOptions } from '@/composables/useSSEConnection'
import { createActiveVoteSync, type ActiveVoteSyncVote } from '@/utils/activeVoteEvents'
import { createVoteEventBus } from '@/utils/voteEventBus'
import type { PublicVoteWithEventDto } from '~~/shared/types/api'

interface Vote extends ActiveVoteSyncVote {
  name: string
}

const DELAY = 500

function vote(id: string, eventId = 'e1'): Vote {
  return { id, name: id, event: { id: eventId } }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

/** Lets awaited fetches settle. */
async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

/**
 * A sync whose loads are answered by hand: each call to fetchActiveVote
 * pushes a deferred onto `requests`, unless `autoAnswer` is given.
 */
function setup(initial: Vote | null = null, options: { autoAnswer?: Vote | null } = {}) {
  let activeVote = initial
  const requests: Array<ReturnType<typeof deferred<Vote | null>>> = []
  const fetchActiveVote = vi.fn(() => {
    if (options.autoAnswer !== undefined) return Promise.resolve(options.autoAnswer)
    const request = deferred<Vote | null>()
    requests.push(request)
    return request.promise
  })
  const onSettled = vi.fn()
  const setActiveVote = vi.fn((next: Vote | null) => {
    activeVote = next
  })
  const sync = createActiveVoteSync<Vote>({
    getActiveVote: () => activeVote,
    setActiveVote,
    fetchActiveVote,
    onSettled,
    refetchDelayMs: () => DELAY,
  })
  return { sync, fetchActiveVote, setActiveVote, onSettled, requests, current: () => activeVote }
}

/** A sync that has loaded `active` through its first connection. */
async function loaded(active: Vote | null) {
  const s = setup(null, { autoAnswer: active })
  s.sync.onEvent('connected', { timestamp: 't' })
  await flush()
  s.fetchActiveVote.mockClear()
  return s
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createActiveVoteSync', () => {
  describe('connections', () => {
    // The load at mount may have failed, and an open or close sent before the
    // stream subscribed is lost: the first connection reloads at once.
    it('reloads at once on the first connection', () => {
      const { sync, fetchActiveVote } = setup()

      sync.onEvent('connected', { timestamp: 't' })

      expect(fetchActiveVote).toHaveBeenCalledTimes(1)
    })

    // The bus hands a late subscriber the stream's `connected` again; for the
    // sync it is its first connection all the same.
    it('reloads at once on the connected a late subscriber gets', () => {
      const { sync, fetchActiveVote } = setup()

      sync.onEvent('connected', { timestamp: 't', replay: true })

      expect(fetchActiveVote).toHaveBeenCalledTimes(1)
    })

    it('reloads after the delay on a reconnection', () => {
      const { sync, fetchActiveVote } = setup()
      sync.onEvent('connected', { timestamp: 't' })

      sync.onEvent('connected', { timestamp: 'u' })
      expect(fetchActiveVote).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(DELAY)
      expect(fetchActiveVote).toHaveBeenCalledTimes(2)
      // The bus sends `connected` on every reconnection and then calls
      // onReconnect: a second reload there would double every request.
      expect(sync).not.toHaveProperty('onReconnect')
    })

    it('reloads on a connection without a payload', () => {
      const { sync, fetchActiveVote } = setup()

      sync.onEvent('connected', null)

      expect(fetchActiveVote).toHaveBeenCalledTimes(1)
    })
  })

  describe('opening and closing', () => {
    it('reloads after the delay when a vote opens, merging opens close together', () => {
      const { sync, fetchActiveVote } = setup()

      sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: true })
      sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: true })
      expect(fetchActiveVote).not.toHaveBeenCalled()

      vi.advanceTimersByTime(DELAY)
      expect(fetchActiveVote).toHaveBeenCalledTimes(1)
    })

    it('clears the active vote on its close without a request', async () => {
      const { sync, fetchActiveVote, current } = await loaded(vote('v1'))
      expect(current()?.id).toBe('v1')

      sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: false })
      vi.advanceTimersByTime(DELAY)

      expect(current()).toBeNull()
      expect(fetchActiveVote).not.toHaveBeenCalled()
    })

    it('never lets a load sent before the close bring the vote back', async () => {
      const s = setup(vote('v1'))
      void s.sync.refresh()

      s.sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: false })
      s.requests[0]!.resolve(vote('v1'))
      await flush()

      expect(s.current()).toBeNull()
      // The request itself succeeded: the active vote is known (none).
      expect(s.onSettled).toHaveBeenCalledWith(true)
    })

    // Showing or hiding a closed vote (or its event) also sends open: false.
    it('keeps a load in flight when another vote reports open: false', async () => {
      const s = setup(null)
      void s.sync.refresh()

      s.sync.onEvent('vote-status-change', {
        voteId: 'w',
        eventId: 'e1',
        open: false,
        visible: true,
      })
      s.requests[0]!.resolve(vote('v1'))
      await flush()

      expect(s.current()?.id).toBe('v1')
    })

    it('drops a load sent before the close of a vote it does not hold yet', async () => {
      const s = setup(null)
      void s.sync.refresh()

      // The first load is in flight, so the sync holds no vote yet.
      s.sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: false })
      s.requests[0]!.resolve(vote('v1'))
      await flush()

      expect(s.current()).toBeNull()
      expect(s.onSettled).toHaveBeenCalledWith(true)
      expect(s.fetchActiveVote).toHaveBeenCalledTimes(1)
    })

    it('keeps a load in flight when the closed vote opened again', async () => {
      const s = setup(null)
      void s.sync.refresh()
      s.sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: false })
      s.sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: true })

      s.requests[0]!.resolve(vote('v1'))
      await flush()
      expect(s.current()?.id).toBe('v1')
    })

    it('forgets closes once no load is in flight', async () => {
      const s = setup(null)
      void s.sync.refresh()
      s.sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: false })
      s.requests[0]!.resolve(null)
      await flush()

      // A later load that shows the vote open (it was reopened) is kept.
      void s.sync.refresh()
      s.requests[1]!.resolve(vote('v1'))
      await flush()
      expect(s.current()?.id).toBe('v1')
    })

    it('retries on a close while nothing has loaded and no load is in flight', async () => {
      const s = setup(null)
      void s.sync.refresh()
      s.requests[0]!.reject(new Error('offline'))
      await flush()

      s.sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: false })
      vi.advanceTimersByTime(DELAY)
      expect(s.fetchActiveVote).toHaveBeenCalledTimes(2)
    })

    it('ignores the close of another vote', async () => {
      const { sync, fetchActiveVote, setActiveVote, current } = await loaded(vote('v1'))
      setActiveVote.mockClear()

      sync.onEvent('vote-status-change', { voteId: 'v2', eventId: 'e1', open: false })
      vi.advanceTimersByTime(DELAY)

      expect(current()?.id).toBe('v1')
      expect(setActiveVote).not.toHaveBeenCalled()
      expect(fetchActiveVote).not.toHaveBeenCalled()
    })

    it('ignores count updates and vote-closed', async () => {
      const { sync, fetchActiveVote, setActiveVote } = await loaded(vote('v1'))
      setActiveVote.mockClear()

      sync.onEvent('vote-count-update', { voteId: 'v1', eventId: 'e1', options: [] })
      sync.onEvent('vote-closed', { voteId: 'v1', eventId: 'e1', winnerIds: ['a'] })
      vi.advanceTimersByTime(DELAY)

      expect(setActiveVote).not.toHaveBeenCalled()
      expect(fetchActiveVote).not.toHaveBeenCalled()
    })
  })

  describe('content-changed', () => {
    const cases: Array<[string, Record<string, unknown>, boolean]> = [
      ['another event', { scope: 'event', eventId: 'e2' }, false],
      ['another vote of the same event', { scope: 'vote', eventId: 'e1', voteId: 'v2' }, false],
      ['the event list', { scope: 'events' }, false],
      ['the active vote', { scope: 'vote', eventId: 'e1', voteId: 'v1' }, true],
      ['the options of the active vote', { scope: 'options', eventId: 'e1', voteId: 'v1' }, true],
      ['the event of the active vote', { scope: 'event', eventId: 'e1' }, true],
    ]

    it.each(cases)('with a vote active, for %s: reloads = %s', async (_, data, reloads) => {
      const { sync, fetchActiveVote } = await loaded(vote('v1', 'e1'))

      sync.onEvent('content-changed', data)
      vi.advanceTimersByTime(DELAY)

      expect(fetchActiveVote).toHaveBeenCalledTimes(reloads ? 1 : 0)
    })

    it('ignores every edit once loaded with no vote open: an edit never opens one', async () => {
      const { sync, fetchActiveVote } = await loaded(null)

      sync.onEvent('content-changed', { scope: 'vote', eventId: 'e1', voteId: 'v1' })
      sync.onEvent('content-changed', { scope: 'event', eventId: 'e1' })
      vi.advanceTimersByTime(DELAY)

      expect(fetchActiveVote).not.toHaveBeenCalled()
    })

    it('reloads on any edit while nothing has loaded yet', async () => {
      const s = setup(null)
      void s.sync.refresh()
      s.requests[0]!.reject(new Error('offline'))
      await flush()
      s.fetchActiveVote.mockClear()

      s.sync.onEvent('content-changed', { scope: 'event', eventId: 'e2' })
      vi.advanceTimersByTime(DELAY)

      expect(s.fetchActiveVote).toHaveBeenCalledTimes(1)
    })
  })

  describe('loading', () => {
    it('lets overlapping loads land in the order they were sent', async () => {
      const s = setup(null)
      void s.sync.refresh()
      void s.sync.refresh()

      s.requests[1]!.resolve(vote('v2'))
      await flush()
      s.requests[0]!.resolve(vote('v1'))
      await flush()

      expect(s.current()?.id).toBe('v2')
    })

    it('keeps the last known vote when a load fails', async () => {
      const s = setup(vote('v1'))
      void s.sync.refresh()

      s.requests[0]!.reject(new Error('offline'))
      await flush()

      expect(s.current()?.id).toBe('v1')
      expect(s.setActiveVote).not.toHaveBeenCalled()
      expect(s.onSettled).toHaveBeenCalledWith(false)
    })

    it('stores the loaded vote and reports success', async () => {
      const s = setup(null)
      void s.sync.refresh()

      s.requests[0]!.resolve(vote('v1'))
      await flush()

      expect(s.current()?.id).toBe('v1')
      expect(s.onSettled).toHaveBeenCalledWith(true)
    })

    it('after cancel(), drops the pending reload and ignores loads in flight', async () => {
      const s = setup(null)
      void s.sync.refresh()
      s.sync.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: true })

      s.sync.cancel()
      s.requests[0]!.resolve(vote('v1'))
      await flush()
      vi.advanceTimersByTime(DELAY)
      s.sync.onEvent('connected', { timestamp: 't' })

      expect(s.fetchActiveVote).toHaveBeenCalledTimes(1)
      expect(s.current()).toBeNull()
      expect(s.onSettled).not.toHaveBeenCalled()
    })
  })

  // useActiveVote runs the sync on this DTO; only nuxt typecheck reaches it.
  it('accepts the active vote DTO', () => {
    expectTypeOf<PublicVoteWithEventDto>().toMatchTypeOf<ActiveVoteSyncVote>()
  })

  it('works as a subscriber of the shared vote event bus', async () => {
    const clients: UseSSEConnectionOptions[] = []
    const bus = createVoteEventBus({
      createClient: (options) => {
        clients.push(options)
        return { connect() {}, disconnect() {}, reconnect() {} }
      },
    })
    const s = setup(null, { autoAnswer: vote('v1') })

    bus.subscribe(s.sync)
    expect(clients).toHaveLength(1)
    const client = clients[0]!

    client.onConnectionStateChange?.(true)
    client.onEvent('connected', { timestamp: 't' })
    expect(s.fetchActiveVote).toHaveBeenCalledTimes(1)
    await flush()
    expect(s.current()?.id).toBe('v1')

    client.onConnectionStateChange?.(false)
    client.onConnectionStateChange?.(true)
    client.onEvent('connected', { timestamp: 'u' })
    expect(s.fetchActiveVote).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(DELAY)
    expect(s.fetchActiveVote).toHaveBeenCalledTimes(2)

    client.onEvent('vote-status-change', { voteId: 'v1', eventId: 'e1', open: false })
    expect(s.current()).toBeNull()

    bus.dispose()
  })
})
