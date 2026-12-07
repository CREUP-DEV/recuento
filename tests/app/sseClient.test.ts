import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeSSEClient } from '@/composables/useSSEConnection'
import {
  FakeEventSource,
  fakeEventSource,
  installFakeSSEBrowser,
  type FakeDocument,
  type FakeTarget,
} from '../helpers/fakeEventSource'

let sources: FakeEventSource[] = []
let windowStub: FakeTarget
let documentStub: FakeDocument

let client: ReturnType<typeof makeSSEClient> | null = null

const source = fakeEventSource

function setup() {
  const states: boolean[] = []
  const events: string[] = []
  const reconnects = { count: 0 }
  client = makeSSEClient({
    url: '/api/sse/votes',
    onEvent: (type) => events.push(type),
    onConnectionStateChange: (connected) => states.push(connected),
    onReconnect: () => reconnects.count++,
  })
  client.connect()
  return { client, states, events, reconnects }
}

/** Connects and receives the first `connected` event. */
function setupConnected() {
  const ctx = setup()
  source(0).emit('connected')
  return ctx
}

function fireWindow(name: string, e?: { persisted?: boolean }) {
  windowStub.only(name)(e)
}

function fireDocument(name: string) {
  documentStub.only(name)()
}

beforeEach(() => {
  vi.useFakeTimers()
  // Backoff jitter is 0.75 + random * 0.5: pin it to exactly 1x.
  vi.spyOn(Math, 'random').mockReturnValue(0.5)
  // Pin the clock too: nothing below may depend on the real date.
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  ;({ windowStub, documentStub } = installFakeSSEBrowser())
  sources = FakeEventSource.instances
})

afterEach(() => {
  client?.disconnect()
  client = null
  vi.useRealTimers()
})

describe('makeSSEClient', () => {
  it('opens one stream and does not treat the first connection as a reconnect', () => {
    const { states, reconnects } = setup()
    expect(sources).toHaveLength(1)
    expect(source(0).url).toBe('/api/sse/votes')
    source(0).emit('connected')
    expect(states).toEqual([true])
    expect(reconnects.count, 'first connection is not a reconnect').toBe(0)
  })

  it('keeps the connection while pings arrive past the timeout', () => {
    setupConnected()
    for (let i = 0; i < 5; i++) {
      vi.advanceTimersByTime(20_000)
      source(0).emit('ping')
    }
    expect(sources, 'pings keep the connection').toHaveLength(1)
    expect(source(0).closed).toBe(false)
  })

  it('drops a stream silent for 50 s, reopens at once and calls onReconnect', () => {
    const { states, reconnects } = setupConnected()
    vi.advanceTimersByTime(49_999)
    expect(sources).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(source(0).closed, 'stale source closed').toBe(true)
    expect(sources, 'reopened immediately').toHaveLength(2)
    expect(states).toEqual([true, false])
    source(1).emit('connected')
    expect(reconnects.count, 'onReconnect after a drop').toBe(1)
    expect(states).toEqual([true, false, true])
  })

  it('also counts named events as activity', () => {
    const { events } = setupConnected()
    vi.advanceTimersByTime(40_000)
    source(0).emit('vote-count-update', '{"voteId":"x"}')
    vi.advanceTimersByTime(40_000)
    expect(sources, 'named events reset the watchdog').toHaveLength(1)
    expect(events).toContain('vote-count-update')
  })

  it('reconnects after the backoff on error and ignores a late error from a replaced stream', () => {
    const { states } = setupConnected()
    source(0).fail()
    expect(states.at(-1)).toBe(false)
    expect(source(0).closed).toBe(true)
    expect(sources, 'waits for backoff').toHaveLength(1)
    vi.advanceTimersByTime(999)
    expect(sources).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(sources, 'reconnected after backoff').toHaveLength(2)
    source(0).fail()
    expect(sources, 'stale error ignored').toHaveLength(2)
    vi.advanceTimersByTime(60_000)
    // Had the stale error been handled, it would have closed the new stream
    // and scheduled another reconnect.
    expect(sources).toHaveLength(2)
    expect(source(1).closed).toBe(false)
  })

  it('doubles the backoff while reconnects keep failing and resets it once connected', () => {
    setupConnected()
    source(0).fail()
    vi.advanceTimersByTime(1_000)
    expect(sources).toHaveLength(2)
    source(1).fail()
    vi.advanceTimersByTime(1_300)
    expect(sources, 'second wait is longer than the first').toHaveLength(2)
    vi.advanceTimersByTime(700)
    expect(sources, 'second wait is 2 s').toHaveLength(3)
    source(2).fail()
    vi.advanceTimersByTime(3_999)
    expect(sources).toHaveLength(3)
    vi.advanceTimersByTime(1)
    expect(sources, 'third wait is 4 s').toHaveLength(4)
    source(3).emit('connected')
    source(3).fail()
    vi.advanceTimersByTime(1_000)
    expect(sources, 'a connection resets the backoff').toHaveLength(5)
  })

  it('caps the backoff at 30 s', () => {
    setupConnected()
    let opened = 1
    // 1, 2, 4, 8, 16 s, then capped at 30 s.
    for (const wait of [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]) {
      source(opened - 1).fail()
      vi.advanceTimersByTime(wait - 1)
      expect(sources).toHaveLength(opened)
      vi.advanceTimersByTime(1)
      opened++
      expect(sources).toHaveLength(opened)
    }
  })

  it('restarts after a random 0-2 s when the browser comes back online', () => {
    setupConnected()
    source(0).fail()
    expect(sources).toHaveLength(1)
    fireWindow('online')
    expect(sources, 'online waits for its jitter').toHaveLength(1)
    // Math.random() is 0.5: half of the 2 s window. The 1 s backoff armed by
    // the error would fire at the same moment; online replaces it.
    vi.advanceTimersByTime(999)
    expect(sources).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(sources, 'restarted after the jitter').toHaveLength(2)
    vi.advanceTimersByTime(5_000)
    expect(sources, 'no extra reconnect from the cancelled backoff timer').toHaveLength(2)
  })

  it('spreads the online restart up to 2 s', () => {
    vi.mocked(Math.random).mockReturnValue(0.999)
    setupConnected()
    fireWindow('online')
    vi.advanceTimersByTime(1_997)
    expect(sources, 'still waiting near the top of the window').toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(sources).toHaveLength(2)
  })

  it('restarts a connection that looks fresh when the browser comes back online', () => {
    setupConnected()
    fireWindow('online')
    vi.advanceTimersByTime(1_000)
    expect(source(0).closed, 'a socket that died while offline is not trusted').toBe(true)
    expect(sources).toHaveLength(2)
  })

  it('cancels the online restart when a connection lands during the wait', () => {
    const { states } = setupConnected()
    source(0).fail()
    vi.advanceTimersByTime(1_000)
    // The backoff reopened it; `online` fires (twice) before it connects.
    expect(sources).toHaveLength(2)
    fireWindow('online')
    fireWindow('online')
    source(1).emit('connected')
    vi.advanceTimersByTime(5_000)
    expect(sources, 'online restart cancelled').toHaveLength(2)
    expect(source(1).closed).toBe(false)
    expect(states.at(-1)).toBe(true)
  })

  it('does not reconnect twice when the socket errors during the online wait', () => {
    // Backoff 1.2 s, online jitter 1.8 s: without the guard the backoff would
    // reopen the stream and the online restart would drop it again.
    vi.mocked(Math.random).mockReturnValue(0.9)
    setupConnected()
    fireWindow('online')
    source(0).fail()
    vi.advanceTimersByTime(5_000)
    expect(sources, 'only the online restart reopened it').toHaveLength(2)
  })

  it('restarts on visibilitychange only when the connection is stale', () => {
    setupConnected()
    fireDocument('visibilitychange')
    expect(sources, 'fresh connection kept on visible').toHaveLength(1)
    // The tab was frozen in the background: the clock moved, timers did not run.
    vi.setSystemTime(Date.now() + 60_000)
    documentStub.visibilityState = 'hidden'
    fireDocument('visibilitychange')
    expect(sources, 'hidden tab is left alone').toHaveLength(1)
    documentStub.visibilityState = 'visible'
    fireDocument('visibilitychange')
    expect(sources, 'stale connection restarted on visible').toHaveLength(2)
  })

  it('restarts on visibilitychange while disconnected', () => {
    setupConnected()
    source(0).fail()
    fireDocument('visibilitychange')
    expect(sources, 'a dropped stream counts as stale').toHaveLength(2)
  })

  it('restarts on pageshow only when restored from the back/forward cache', () => {
    setupConnected()
    fireWindow('pageshow', { persisted: false })
    expect(sources).toHaveLength(1)
    fireWindow('pageshow', { persisted: true })
    expect(sources).toHaveLength(2)
    expect(source(0).closed).toBe(true)
  })

  it('stops reconnecting and removes its listeners on disconnect', () => {
    const { client: sse, states } = setupConnected()
    expect(windowStub.names()).toEqual(['online', 'pageshow'])
    expect(documentStub.names()).toEqual(['visibilitychange'])
    const online = windowStub.only('online')
    const pageshow = windowStub.only('pageshow')
    const visibilitychange = documentStub.only('visibilitychange')
    sse.disconnect()
    expect(source(0).closed).toBe(true)
    expect(states.at(-1)).toBe(false)
    vi.advanceTimersByTime(120_000)
    expect(sources, 'no reconnect after disconnect').toHaveLength(1)
    // The stubs only drop a listener when handed the function that was added.
    expect(windowStub.count(), 'window listeners removed').toBe(0)
    expect(documentStub.count(), 'document listeners removed').toBe(0)
    // A browser event already queued when disconnect ran must not reopen it.
    vi.setSystemTime(Date.now() + 60_000)
    online()
    pageshow({ persisted: true })
    visibilitychange()
    vi.advanceTimersByTime(5_000)
    expect(sources, 'late browser events open nothing').toHaveLength(1)
  })

  it('reattaches one set of listeners on reconnect after disconnect', () => {
    const { client: sse } = setupConnected()
    sse.disconnect()
    sse.reconnect()
    expect(sources, 'reconnect opens a new stream').toHaveLength(2)
    expect(windowStub.names()).toEqual(['online', 'pageshow'])
    expect(documentStub.names()).toEqual(['visibilitychange'])
    expect(windowStub.count() + documentStub.count(), 'no duplicate listeners').toBe(3)
    source(1).emit('connected')
    fireWindow('online')
    vi.advanceTimersByTime(2_000)
    expect(sources, 'reattached online listener works').toHaveLength(3)
  })

  it('passes parsed event data through and survives malformed data', () => {
    const received: Array<[string, unknown]> = []
    client = makeSSEClient({
      url: () => '/api/sse/votes?t=1',
      onEvent: (type, data) => received.push([type, data]),
    })
    client.connect()
    expect(source(0).url).toBe('/api/sse/votes?t=1')
    source(0).emit('connected', '{"clientId":"c"}')
    source(0).emit('vote-closed', 'not json')
    source(0).emit('vote-closed', '{"voteId":"v1"}')
    expect(received).toEqual([
      ['connected', { clientId: 'c' }],
      ['vote-closed', { voteId: 'v1' }],
    ])
  })
})
