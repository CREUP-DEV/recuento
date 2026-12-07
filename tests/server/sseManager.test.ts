import type { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoteCountUpdateEvent } from '~~/shared/types/sseEvents'

interface FakeClient extends EventEmitter {
  config: unknown
  connect: ReturnType<typeof vi.fn>
  query: ReturnType<typeof vi.fn>
  end: ReturnType<typeof vi.fn>
}

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
  poolOptions: { connectionString: 'postgres://test', max: 10 },
  clients: [] as FakeClient[],
  /** Runs on each new listener client before the module uses it (to script failures). */
  setupClient: null as ((client: FakeClient) => void) | null,
}))

// The real module reads DATABASE_URL and builds a pg Pool when imported.
vi.mock('~~/server/db', () => ({
  databasePool: { query: mocks.query, options: mocks.poolOptions },
}))
vi.mock('~~/server/utils/logger', () => ({ logError: mocks.logError, logWarn: mocks.logWarn }))
vi.mock('pg', async () => {
  const { EventEmitter: Emitter } = await import('node:events')
  class Client extends Emitter {
    config: unknown
    connect = vi.fn().mockResolvedValue(undefined)
    query = vi.fn().mockResolvedValue({})
    end = vi.fn().mockResolvedValue(undefined)
    constructor(config: unknown) {
      super()
      this.config = config
      mocks.clients.push(this as unknown as FakeClient)
      mocks.setupClient?.(this as unknown as FakeClient)
    }
  }
  return { Client, default: { Client } }
})

type SSEManager = typeof import('~~/server/utils/sseManager')

const MAX_PER_IP = 500
const MAX_TOTAL = 3000

let sse: SSEManager

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function countUpdate(voteId = 'vote1'): VoteCountUpdateEvent {
  return {
    type: 'vote-count-update',
    voteId,
    eventId: 'event1',
    minimumVotes: null,
    maxWinners: 1,
    confettiEnabled: false,
    options: [
      {
        id: 'opt1',
        label: 'Sí',
        color: '#00ff00',
        count: 3,
        version: 4,
        canWin: true,
        thresholdReached: false,
      },
    ],
  }
}

/** Opens `count` connections for `ip`; returns how many were accepted. */
function track(ip: string, count: number) {
  let accepted = 0
  for (let i = 0; i < count; i++) if (sse.trackSSEConnection(ip)) accepted++
  return accepted
}

/** Fills the process cap with 500 connections from each of `ip-0`..`ip-5`. */
function fillProcess(prefix = 'ip') {
  let accepted = 0
  for (let i = 0; i < MAX_TOTAL / MAX_PER_IP; i++) accepted += track(`${prefix}-${i}`, MAX_PER_IP)
  return accepted
}

beforeEach(async () => {
  mocks.query.mockReset()
  mocks.query.mockResolvedValue({ rows: [] })
  mocks.logError.mockReset()
  mocks.logWarn.mockReset()
  mocks.clients.length = 0
  mocks.setupClient = null
  // The defaults, whatever the machine running the tests has set.
  vi.stubEnv('SSE_MAX_CONNECTIONS_PER_IP', undefined)
  vi.stubEnv('SSE_MAX_CONNECTIONS', undefined)
  sse = await loadSSEManager()
})

/** Caps, subscribers and listener state live at module level: reload it (after stubbing env). */
async function loadSSEManager() {
  vi.resetModules()
  return import('~~/server/utils/sseManager')
}

describe('SSE connection caps', () => {
  it('refuses the 501st connection from one IP while another IP still connects', () => {
    expect(track('10.0.0.1', MAX_PER_IP)).toBe(MAX_PER_IP)
    expect(sse.trackSSEConnection('10.0.0.1')).toBe(false)
    expect(sse.trackSSEConnection('10.0.0.2')).toBe(true)
  })

  it('frees exactly one slot per release', () => {
    track('10.0.0.1', MAX_PER_IP)
    sse.releaseSSEConnection('10.0.0.1')
    expect(sse.trackSSEConnection('10.0.0.1')).toBe(true)
    expect(sse.trackSSEConnection('10.0.0.1')).toBe(false)
  })

  it('refuses any IP once the process holds 3000 connections', () => {
    expect(fillProcess()).toBe(MAX_TOTAL)
    expect(sse.trackSSEConnection('fresh')).toBe(false)
    sse.releaseSSEConnection('ip-3')
    expect(sse.trackSSEConnection('fresh')).toBe(true)
    expect(sse.trackSSEConnection('other')).toBe(false)
  })

  it('does not free two slots when an IP is released twice', () => {
    expect(sse.trackSSEConnection('solo')).toBe(true)
    // 2999 more: five full IPs and one with 499.
    for (let i = 0; i < 5; i++) track(`ip-${i}`, MAX_PER_IP)
    expect(track('ip-5', MAX_PER_IP - 1)).toBe(MAX_PER_IP - 1)
    expect(sse.trackSSEConnection('fresh')).toBe(false)

    sse.releaseSSEConnection('solo')
    sse.releaseSSEConnection('solo')

    expect(sse.trackSSEConnection('fresh-a')).toBe(true)
    expect(sse.trackSSEConnection('fresh-b')).toBe(false)
  })

  it('ignores releases for an IP it never tracked', () => {
    sse.releaseSSEConnection('ghost')
    sse.releaseSSEConnection('ghost')
    // A counter driven below zero would let more than 3000 in.
    expect(fillProcess()).toBe(MAX_TOTAL)
    expect(sse.trackSSEConnection('fresh')).toBe(false)
  })

  it('returns the counters to zero once every connection is released', () => {
    fillProcess()
    for (let i = 0; i < MAX_TOTAL / MAX_PER_IP; i++) {
      for (let j = 0; j < MAX_PER_IP; j++) sse.releaseSSEConnection(`ip-${i}`)
    }
    // Per-IP counter: a full 500 fits again on a previously full IP.
    expect(track('ip-0', MAX_PER_IP + 1)).toBe(MAX_PER_IP)
    // Process counter: 3000 fit in total again.
    expect(fillProcess('again')).toBe(MAX_TOTAL - MAX_PER_IP)
    expect(sse.trackSSEConnection('last')).toBe(false)
  })
})

describe('SSE connection caps from the environment', () => {
  it('reads both caps when the module loads', async () => {
    vi.stubEnv('SSE_MAX_CONNECTIONS_PER_IP', '2')
    vi.stubEnv('SSE_MAX_CONNECTIONS', '3')
    sse = await loadSSEManager()

    expect(track('a', 3)).toBe(2)
    expect(track('b', 3)).toBe(1)
    expect(sse.trackSSEConnection('c')).toBe(false)
    expect(mocks.logWarn).not.toHaveBeenCalled()
  })

  it('accepts surrounding whitespace', async () => {
    vi.stubEnv('SSE_MAX_CONNECTIONS_PER_IP', ' 2 ')
    sse = await loadSSEManager()

    expect(track('a', 3)).toBe(2)
    expect(mocks.logWarn).not.toHaveBeenCalled()
  })

  it('keeps the defaults without a warning when the variables are unset', () => {
    expect(track('a', MAX_PER_IP + 1)).toBe(MAX_PER_IP)
    expect(fillProcess('more')).toBe(MAX_TOTAL - MAX_PER_IP)
    expect(mocks.logWarn).not.toHaveBeenCalled()
  })

  it.each(['', '  ', '0', '-1', '1.5', '1e3', '12abc', 'abc', '0x10', '99999999999999999999'])(
    'falls back to the defaults and warns for %j',
    async (raw) => {
      vi.stubEnv('SSE_MAX_CONNECTIONS_PER_IP', raw)
      vi.stubEnv('SSE_MAX_CONNECTIONS', raw)
      sse = await loadSSEManager()

      expect(track('a', MAX_PER_IP + 1)).toBe(MAX_PER_IP)
      expect(fillProcess('more')).toBe(MAX_TOTAL - MAX_PER_IP)
      expect(mocks.logWarn).toHaveBeenCalledTimes(2)
      expect(mocks.logWarn).toHaveBeenCalledWith('sse.config', {
        variable: 'SSE_MAX_CONNECTIONS_PER_IP',
        value: raw,
        fallback: MAX_PER_IP,
      })
      expect(mocks.logWarn).toHaveBeenCalledWith('sse.config', {
        variable: 'SSE_MAX_CONNECTIONS',
        value: raw,
        fallback: MAX_TOTAL,
      })
    }
  )

  it('falls back only for the invalid variable', async () => {
    vi.stubEnv('SSE_MAX_CONNECTIONS_PER_IP', 'many')
    vi.stubEnv('SSE_MAX_CONNECTIONS', '4')
    sse = await loadSSEManager()

    expect(track('a', 5)).toBe(4)
    expect(mocks.logWarn).toHaveBeenCalledTimes(1)
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'sse.config',
      expect.objectContaining({ variable: 'SSE_MAX_CONNECTIONS_PER_IP' })
    )
  })

  it('exports the defaults the caps fall back to', () => {
    expect(sse.DEFAULT_SSE_MAX_CONNECTIONS_PER_IP).toBe(MAX_PER_IP)
    expect(sse.DEFAULT_SSE_MAX_CONNECTIONS).toBe(MAX_TOTAL)
    expect(sse.resolveSSEConnectionCap('X', '7', 1)).toBe(7)
    expect(sse.resolveSSEConnectionCap('X', undefined, 1)).toBe(1)
  })
})

describe('SSE publish path', () => {
  it('delivers the event locally and publishes it through pg_notify', () => {
    const handler = vi.fn()
    sse.onSSEEvent(handler)
    const data = countUpdate()

    sse.emitVoteUpdate(data)

    expect(handler).toHaveBeenCalledTimes(1)
    const received = handler.mock.calls[0]![0]
    expect(received).toStrictEqual({
      type: 'vote-count-update',
      voteId: 'vote1',
      json: expect.any(String),
    })
    expect(JSON.parse(received.json)).toEqual(data)

    expect(mocks.query).toHaveBeenCalledTimes(1)
    const [sql, params] = mocks.query.mock.calls[0]!
    expect(sql).toBe('SELECT pg_notify($1, $2)')
    expect(params[0]).toBe('recuento_sse')
    const payload = JSON.parse(params[1])
    expect(payload).toMatchObject({
      type: 'vote-count-update',
      voteId: 'vote1',
      json: received.json,
    })
    expect(typeof payload.origin).toBe('string')
    expect(payload.origin.length).toBeGreaterThan(0)
  })

  it('still delivers locally and logs when pg_notify fails', async () => {
    const error = new Error('connection lost')
    mocks.query.mockRejectedValueOnce(error)
    const handler = vi.fn()
    sse.onSSEEvent(handler)

    expect(() => sse.emitVoteUpdate(countUpdate())).not.toThrow()
    await flush()

    expect(handler).toHaveBeenCalledTimes(1)
    expect(mocks.logError).toHaveBeenCalledWith('sse.notify', error)
  })

  it('stops delivering to a handler after it unsubscribes', () => {
    const handler = vi.fn()
    const unsubscribe = sse.onSSEEvent(handler)
    expect(sse.getSSESubscriberCount()).toBe(1)

    unsubscribe()
    sse.emitVoteUpdate(countUpdate())

    expect(handler).not.toHaveBeenCalled()
    expect(sse.getSSESubscriberCount()).toBe(0)
  })
})

describe('SSE PostgreSQL relay', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  function lastClient() {
    const client = mocks.clients.at(-1)
    if (!client) throw new Error('no listener client was created')
    return client
  }

  async function startListener() {
    await sse.startSSEPostgresListener()
    return lastClient()
  }

  function notify(client: EventEmitter, payload: unknown) {
    client.emit('notification', {
      channel: 'recuento_sse',
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    })
  }

  /** Fake timers with jitter pinned to its maximum, so delays are exact powers of two. */
  function useReconnectClock() {
    vi.useFakeTimers()
    vi.spyOn(Math, 'random').mockReturnValue(1)
  }

  it('listens on recuento_sse with its own client built from the pool settings', async () => {
    const client = await startListener()
    expect(mocks.clients).toHaveLength(1)
    expect(client.config).toMatchObject({
      ...mocks.poolOptions,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    })
    expect(client.connect).toHaveBeenCalledTimes(1)
    expect(client.query).toHaveBeenCalledWith('LISTEN recuento_sse')
  })

  it('skips the notifications this instance published', async () => {
    const client = await startListener()
    sse.emitVoteUpdate(countUpdate())
    const ownPayload = mocks.query.mock.calls[0]![1][1] as string

    const handler = vi.fn()
    sse.onSSEEvent(handler)
    notify(client, ownPayload)

    expect(handler).not.toHaveBeenCalled()
  })

  it('relays notifications from other instances without their origin', async () => {
    const client = await startListener()
    const handler = vi.fn()
    sse.onSSEEvent(handler)
    const json = JSON.stringify(countUpdate('vote2'))

    notify(client, { type: 'vote-count-update', voteId: 'vote2', json, origin: 'other:instance' })

    expect(handler).toHaveBeenCalledTimes(1)
    expect(handler).toHaveBeenCalledWith({ type: 'vote-count-update', voteId: 'vote2', json })
    expect(handler.mock.calls[0]![0]).not.toHaveProperty('origin')
    // Relayed events are not published again.
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('ignores empty or incomplete notifications and logs unparsable ones', async () => {
    const client = await startListener()
    const handler = vi.fn()
    sse.onSSEEvent(handler)

    client.emit('notification', { channel: 'recuento_sse' })
    client.emit('notification', { channel: 'recuento_sse', payload: '' })
    notify(client, { voteId: 'vote1', json: '{}', origin: 'other' })
    notify(client, { type: 'vote-count-update', origin: 'other' })
    expect(handler).not.toHaveBeenCalled()
    expect(mocks.logError).not.toHaveBeenCalled()

    notify(client, '{not json')
    expect(handler).not.toHaveBeenCalled()
    expect(mocks.logError).toHaveBeenCalledWith('sse.notification.parse', expect.any(SyntaxError))
  })

  it('connects only once when started twice', async () => {
    await startListener()
    await sse.startSSEPostgresListener()
    expect(mocks.clients).toHaveLength(1)
  })

  it('reconnects with a fresh client after a connection error', async () => {
    useReconnectClock()
    const first = await startListener()
    const error = new Error('terminating connection due to administrator command')

    first.emit('error', error)
    await flush()

    expect(mocks.logError).toHaveBeenCalledTimes(1)
    expect(mocks.logError).toHaveBeenCalledWith('sse.listener', error)
    expect(first.end).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(999)
    expect(mocks.clients).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.clients).toHaveLength(2)
    const second = lastClient()
    expect(second.query).toHaveBeenCalledWith('LISTEN recuento_sse')

    // The new client relays; the dead one no longer does.
    const handler = vi.fn()
    sse.onSSEEvent(handler)
    const json = JSON.stringify(countUpdate())
    notify(first, { type: 'vote-count-update', voteId: 'vote1', json, origin: 'other' })
    expect(handler).not.toHaveBeenCalled()
    notify(second, { type: 'vote-count-update', voteId: 'vote1', json, origin: 'other' })
    expect(handler).toHaveBeenCalledTimes(1)
  })

  it('reconnects after the connection ends unexpectedly', async () => {
    useReconnectClock()
    const first = await startListener()

    first.emit('end')
    await vi.advanceTimersByTimeAsync(1000)

    expect(mocks.logError).toHaveBeenCalledWith('sse.listener', expect.any(Error))
    expect(mocks.clients).toHaveLength(2)
    expect(lastClient().query).toHaveBeenCalledWith('LISTEN recuento_sse')
  })

  it('handles error followed by end as one drop: one log, one new client, one LISTEN', async () => {
    useReconnectClock()
    const first = await startListener()

    first.emit('error', new Error('connection reset'))
    first.emit('end')
    // Ending a broken client can emit again; it must not crash or count twice.
    expect(() => first.emit('error', new Error('again'))).not.toThrow()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(mocks.logError).toHaveBeenCalledTimes(1)
    expect(mocks.clients).toHaveLength(2)
    const listens = mocks.clients.flatMap((client) =>
      client.query.mock.calls.filter(([sql]) => sql === 'LISTEN recuento_sse')
    )
    expect(listens).toHaveLength(2)
  })

  it('does not open a second client when started again while waiting to reconnect', async () => {
    useReconnectClock()
    const first = await startListener()
    first.emit('error', new Error('drop'))
    await flush()

    await sse.startSSEPostgresListener()
    expect(mocks.clients).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(1000)
    expect(mocks.clients).toHaveLength(2)
  })

  it('retries a failed start with a backoff that doubles up to 30 s and resets after LISTEN', async () => {
    useReconnectClock()
    let failuresLeft = 7
    mocks.setupClient = (client) => {
      if (failuresLeft > 0) {
        failuresLeft--
        client.connect.mockRejectedValue(new Error('ECONNREFUSED'))
      }
    }

    await sse.startSSEPostgresListener()
    expect(mocks.logError).toHaveBeenLastCalledWith('sse.listener.start', expect.any(Error))
    expect(mocks.clients[0]!.end).toHaveBeenCalled()

    const expectedDelays = [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]
    for (const [index, delay] of expectedDelays.entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(mocks.clients).toHaveLength(index + 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(mocks.clients).toHaveLength(index + 2)
    }
    expect(lastClient().query).toHaveBeenCalledWith('LISTEN recuento_sse')

    // A drop after a successful LISTEN starts again from 1 s.
    lastClient().emit('error', new Error('drop'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(mocks.clients).toHaveLength(expectedDelays.length + 2)
  })

  it('ends the client and retries when LISTEN fails', async () => {
    useReconnectClock()
    mocks.setupClient = (client) => {
      if (mocks.clients.length === 1) client.query.mockRejectedValue(new Error('LISTEN failed'))
    }

    const first = await startListener()
    expect(first.end).toHaveBeenCalledTimes(1)
    expect(mocks.logError).toHaveBeenCalledWith('sse.listener.start', expect.any(Error))

    await vi.advanceTimersByTimeAsync(1000)
    expect(mocks.clients).toHaveLength(2)
    expect(lastClient().query).toHaveBeenCalledWith('LISTEN recuento_sse')
  })

  it('keeps local delivery working while the relay is down', async () => {
    useReconnectClock()
    const first = await startListener()
    first.emit('error', new Error('drop'))
    await flush()

    const handler = vi.fn()
    sse.onSSEEvent(handler)
    sse.emitVoteUpdate(countUpdate())

    expect(handler).toHaveBeenCalledTimes(1)
    expect(mocks.clients).toHaveLength(1)
  })

  it('ends the listener client and calls shutdown handlers on shutdown', async () => {
    useReconnectClock()
    const client = await startListener()
    const onShutdown = vi.fn()
    sse.onSSEShutdown(onShutdown)

    sse.broadcastSSEShutdown()
    await flush()

    expect(onShutdown).toHaveBeenCalledTimes(1)
    expect(client.end).toHaveBeenCalledTimes(1)

    // The end that shutdown causes is not a drop: no log, no reconnect.
    client.emit('end')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.logError).not.toHaveBeenCalled()
    expect(mocks.clients).toHaveLength(1)

    // Handlers run once: a second shutdown does not call them again.
    sse.broadcastSSEShutdown()
    expect(onShutdown).toHaveBeenCalledTimes(1)

    // Nor does a start after shutdown open a client.
    await sse.startSSEPostgresListener()
    expect(mocks.clients).toHaveLength(1)
  })

  it('cancels a pending reconnect on shutdown', async () => {
    useReconnectClock()
    const first = await startListener()
    first.emit('error', new Error('drop'))
    await flush()

    sse.broadcastSSEShutdown()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(mocks.clients).toHaveLength(1)
  })

  it('ends a client whose connect was still in flight when shutdown started', async () => {
    useReconnectClock()
    let resolveConnect = () => {}
    mocks.setupClient = (client) => {
      if (mocks.clients.length === 2) {
        client.connect.mockReturnValue(
          new Promise<void>((resolve) => {
            resolveConnect = resolve
          })
        )
      }
    }
    const first = await startListener()
    first.emit('error', new Error('drop'))
    await vi.advanceTimersByTimeAsync(1000)
    const second = lastClient()
    expect(second.connect).toHaveBeenCalledTimes(1)

    sse.broadcastSSEShutdown()
    resolveConnect()
    await flush()

    expect(second.query).not.toHaveBeenCalled()
    expect(second.end).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.clients).toHaveLength(2)
  })
})

describe('SSE relay reconnect delay', () => {
  it('doubles from 1 s and stays at 30 s', () => {
    const delays = [0, 1, 2, 3, 4, 5, 6, 20, 100].map((attempt) =>
      sse.getSSERelayReconnectDelay(attempt, 1)
    )
    expect(delays).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000, 30_000])
  })

  it('jitters each delay between half and all of it', () => {
    expect(sse.getSSERelayReconnectDelay(0, 0)).toBe(500)
    expect(sse.getSSERelayReconnectDelay(3, 0.5)).toBe(6000)
    expect(sse.getSSERelayReconnectDelay(10, 0)).toBe(15_000)
  })
})
