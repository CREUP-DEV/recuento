import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UseSSEConnectionOptions } from '@/composables/useSSEConnection'
import { makeSSEClient } from '@/composables/useSSEConnection'
import {
  createVoteEventBus,
  isReplayedVoteConnection,
  VOTE_REFETCH_SPREAD_MS,
  type VoteBusEvent,
  type VoteEventBus,
  type VoteEventSubscriber,
} from '@/utils/voteEventBus'
import { FakeEventSource, fakeEventSource, installFakeSSEBrowser } from '../helpers/fakeEventSource'

/**
 * A client driven by hand. It reports a connection the way makeSSEClient
 * does: the state change first, then the `connected` event.
 */
class FakeClient {
  connects = 0
  disconnects = 0
  reconnects = 0
  constructor(public options: UseSSEConnectionOptions) {}
  connect() {
    this.connects++
  }
  disconnect() {
    this.disconnects++
    this.options.onConnectionStateChange?.(false)
  }
  reconnect() {
    this.reconnects++
  }
  open(data: unknown = { timestamp: 't' }) {
    this.options.onConnectionStateChange?.(true)
    this.options.onEvent('connected', data)
  }
  drop() {
    this.options.onConnectionStateChange?.(false)
  }
  emit(type: VoteBusEvent, data: unknown) {
    this.options.onEvent(type, data)
  }
}

interface Recorder extends VoteEventSubscriber {
  log: string[]
  events: Array<[VoteBusEvent, unknown]>
}

function recorder(name = ''): Recorder {
  const log: string[] = []
  const events: Array<[VoteBusEvent, unknown]> = []
  const prefix = name ? `${name}:` : ''
  return {
    log,
    events,
    onEvent(type, data) {
      events.push([type, data])
      log.push(
        `${prefix}${type}${type === 'connected' && isReplayedVoteConnection(data) ? '(replay)' : ''}`
      )
    },
    onReconnect() {
      log.push(`${prefix}reconnect`)
    },
    onConnectionChange(connected) {
      log.push(`${prefix}${connected ? 'up' : 'down'}`)
    },
  }
}

let clients: FakeClient[] = []
let bus: VoteEventBus

function makeBus(opts: { random?: () => number; idleCloseMs?: number } = {}) {
  bus = createVoteEventBus({
    createClient: (options) => {
      const client = new FakeClient(options)
      clients.push(client)
      return client
    },
    ...opts,
  })
  return bus
}

function theClient() {
  expect(clients).toHaveLength(1)
  return clients[0]!
}

const flushMicrotasks = () => Promise.resolve()

beforeEach(() => {
  clients = []
  makeBus()
})

afterEach(() => {
  bus.dispose()
  vi.useRealTimers()
})

describe('createVoteEventBus', () => {
  it('starts one unfiltered client on the first subscribe and shares it', () => {
    expect(clients, 'nothing opened before a subscriber').toHaveLength(0)
    bus.subscribe(recorder())
    bus.subscribe(recorder())
    bus.subscribe(recorder())
    const client = theClient()
    expect(client.connects).toBe(1)
    expect(client.options.url).toBe('/api/sse/votes')
    expect(client.options, 'the bus tracks reconnects itself').not.toHaveProperty('onReconnect')
    expect(bus.subscriberCount()).toBe(3)
  })

  it('delivers each event once, as the same object, to every subscriber', () => {
    const a = recorder()
    const b = recorder()
    bus.subscribe(a)
    bus.subscribe(b)
    const payload = { voteId: 'v1', options: [] }
    theClient().emit('vote-count-update', payload)
    expect(a.events).toEqual([['vote-count-update', payload]])
    expect(a.events[0]![1]).toBe(payload)
    expect(b.events[0]![1]).toBe(payload)
  })

  it('reports the first connection to each subscriber without onReconnect', () => {
    const a = recorder('a')
    bus.subscribe(a)
    expect(bus.isConnected()).toBe(false)
    theClient().open({ timestamp: 't1' })
    expect(a.log).toEqual(['a:connected', 'a:up'])
    expect(a.events[0]![1]).toEqual({ timestamp: 't1' })
    expect(bus.isConnected()).toBe(true)
  })

  it('replays the last connection once to a subscriber that joins while connected', async () => {
    bus.subscribe(recorder())
    const client = theClient()
    client.open({ timestamp: 't1' })
    const late = recorder('late')
    bus.subscribe(late)
    expect(late.log, 'replayed after subscribe() returns').toEqual([])
    await flushMicrotasks()
    expect(late.log).toEqual(['late:connected(replay)', 'late:up'])
    expect(late.events[0]![1]).toEqual({ timestamp: 't1', replay: true })
    expect(client.connects, 'no new stream for a late subscriber').toBe(1)
    await flushMicrotasks()
    expect(late.log, 'one replay only').toHaveLength(2)
    // A later real reconnection is a reconnection for it too.
    client.drop()
    client.open({ timestamp: 't2' })
    expect(late.log.slice(2)).toEqual(['late:down', 'late:connected', 'late:reconnect', 'late:up'])
  })

  it('makes a subscriber that joins while connecting wait for the real connection', async () => {
    const a = recorder('a')
    bus.subscribe(a)
    await flushMicrotasks()
    expect(a.log, 'no replay before any connection').toEqual([])
    theClient().open()
    expect(a.log).toEqual(['a:connected', 'a:up'])
  })

  it('counts a reconnection that a subscriber joined during as its first connection', async () => {
    const old = recorder('old')
    bus.subscribe(old)
    const client = theClient()
    client.open()
    client.drop()
    const joined = recorder('joined')
    bus.subscribe(joined)
    await flushMicrotasks()
    expect(joined.log, 'no replay while reconnecting').toEqual([])
    client.open()
    expect(joined.log).toEqual(['joined:connected', 'joined:up'])
    expect(old.log).toEqual([
      'old:connected',
      'old:up',
      'old:down',
      'old:connected',
      'old:reconnect',
      'old:up',
    ])
  })

  it('skips the replay when a real connection beats the microtask', async () => {
    bus.subscribe(recorder())
    const client = theClient()
    client.open()
    const late = recorder('late')
    bus.subscribe(late)
    client.drop()
    client.open()
    await flushMicrotasks()
    expect(late.log, 'the real connection is its first; no replay after it').toEqual([
      'late:connected',
      'late:up',
    ])
  })

  it('skips the replay when the stream dropped before the microtask', async () => {
    bus.subscribe(recorder())
    const client = theClient()
    client.open()
    const late = recorder('late')
    bus.subscribe(late)
    client.drop()
    await flushMicrotasks()
    expect(late.log).toEqual([])
  })

  it('skips the replay for a subscriber that left before the microtask', async () => {
    bus.subscribe(recorder())
    theClient().open()
    const late = recorder('late')
    bus.subscribe(late)()
    await flushMicrotasks()
    expect(late.log).toEqual([])
  })

  it('survives unsubscribing during dispatch and a throwing subscriber', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const order: string[] = []
    let unsubscribeB = () => {}
    bus.subscribe({
      onEvent() {
        order.push('a')
        unsubscribeB()
        throw new Error('boom')
      },
    })
    unsubscribeB = bus.subscribe({ onEvent: () => order.push('b') })
    bus.subscribe({ onEvent: () => order.push('c') })
    theClient().emit('content-changed', { scope: 'events' })
    expect(order, 'b left during the dispatch; c still ran').toEqual(['a', 'c'])
    expect(console.error).toHaveBeenCalledOnce()
    expect(bus.subscriberCount()).toBe(2)
  })

  it('keeps unsubscribe idempotent and per subscribe() call', () => {
    const shared = recorder()
    const first = bus.subscribe(shared)
    bus.subscribe(shared)
    first()
    first()
    expect(bus.subscriberCount()).toBe(1)
    theClient().emit('vote-closed', { voteId: 'v1' })
    expect(shared.events, 'the second subscription still receives').toHaveLength(1)
  })

  it('forwards reconnect() to the client once, and only while someone listens', () => {
    const unsubscribe = bus.subscribe(recorder())
    const client = theClient()
    bus.reconnect()
    expect(client.reconnects).toBe(1)
    unsubscribe()
    bus.reconnect()
    expect(client.reconnects, 'no stream reopened for nobody').toBe(1)
  })

  it('does nothing on reconnect() before anyone subscribed', () => {
    bus.reconnect()
    expect(clients).toHaveLength(0)
  })

  it('closes the stream only after the idle grace with no subscriber', () => {
    vi.useFakeTimers()
    const unsubscribe = bus.subscribe(recorder())
    const client = theClient()
    client.open()
    unsubscribe()
    vi.advanceTimersByTime(999)
    expect(client.disconnects).toBe(0)
    vi.advanceTimersByTime(1)
    expect(client.disconnects).toBe(1)
    expect(bus.isConnected()).toBe(false)
    // A later subscriber restarts the same client and waits for its connection.
    const next = recorder('next')
    bus.subscribe(next)
    expect(client.connects).toBe(2)
    expect(clients).toHaveLength(1)
    client.open()
    expect(next.log).toEqual(['next:connected', 'next:up'])
  })

  it('reuses the open stream when someone subscribes within the idle grace', async () => {
    vi.useFakeTimers()
    const unsubscribe = bus.subscribe(recorder())
    const client = theClient()
    client.open({ timestamp: 't1' })
    unsubscribe()
    vi.advanceTimersByTime(500)
    const next = recorder('next')
    bus.subscribe(next)
    await flushMicrotasks()
    expect(next.log).toEqual(['next:connected(replay)', 'next:up'])
    vi.advanceTimersByTime(5_000)
    expect(client.disconnects, 'grace timer cancelled').toBe(0)
    expect(client.connects, 'never reopened').toBe(1)
  })

  it('draws one spread share per bus', () => {
    const random = vi.fn(() => 0.25)
    makeBus({ random })
    expect(bus.spreadDelay(VOTE_REFETCH_SPREAD_MS)).toBe(250)
    expect(bus.spreadDelay(2000)).toBe(500)
    expect(bus.spreadDelay(0)).toBe(0)
    expect(random).toHaveBeenCalledOnce()
  })

  it('stops the stream and ignores subscribers after dispose', () => {
    bus.subscribe(recorder())
    const client = theClient()
    bus.dispose()
    expect(client.disconnects).toBe(1)
    expect(bus.subscriberCount()).toBe(0)
    bus.subscribe(recorder())
    expect(client.connects).toBe(1)
  })
})

describe('isReplayedVoteConnection', () => {
  it('is true only for the replay flag', () => {
    expect(isReplayedVoteConnection({ timestamp: 't', replay: true })).toBe(true)
    expect(isReplayedVoteConnection({ timestamp: 't' })).toBe(false)
    expect(isReplayedVoteConnection({ replay: 'true' })).toBe(false)
    expect(isReplayedVoteConnection(null)).toBe(false)
    expect(isReplayedVoteConnection(undefined)).toBe(false)
  })
})

describe('createVoteEventBus with makeSSEClient', () => {
  it('shares one EventSource and replays the connection to a late subscriber', async () => {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(0.5)
    installFakeSSEBrowser()
    bus = createVoteEventBus({ createClient: makeSSEClient })
    const a = recorder('a')
    bus.subscribe(a)
    bus.subscribe(recorder())
    expect(FakeEventSource.instances).toHaveLength(1)
    const source = fakeEventSource(0)
    expect(source.url).toBe('/api/sse/votes')

    source.emit('connected', '{"timestamp":"t1"}')
    expect(a.log).toEqual(['a:connected', 'a:up'])

    const late = recorder('late')
    bus.subscribe(late)
    await flushMicrotasks()
    expect(late.events).toEqual([['connected', { timestamp: 't1', replay: true }]])

    source.emit('vote-status-change', '{"voteId":"v1","open":true}')
    expect(a.events.at(-1)).toEqual(['vote-status-change', { voteId: 'v1', open: true }])
    expect(late.events.at(-1)![1], 'parsed once for everybody').toBe(a.events.at(-1)![1])

    source.fail()
    expect(a.log.at(-1)).toBe('a:down')
    vi.advanceTimersByTime(1_000)
    expect(FakeEventSource.instances).toHaveLength(2)
    fakeEventSource(1).emit('connected', '{"timestamp":"t2"}')
    expect(a.log.slice(-3)).toEqual(['a:connected', 'a:reconnect', 'a:up'])
    expect(late.log.slice(-3)).toEqual(['late:connected', 'late:reconnect', 'late:up'])
    expect(FakeEventSource.instances, 'still one stream at a time').toHaveLength(2)
    expect(source.closed).toBe(true)
  })
})
