import { EventEmitter } from 'node:events'
import type { PoolClient } from 'pg'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { VoteCountUpdateEvent } from '~~/shared/types/sseEvents'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  connect: vi.fn(),
  logError: vi.fn(),
}))

// The real module reads DATABASE_URL and builds a pg Pool when imported.
vi.mock('~~/server/db', () => ({
  databasePool: { query: mocks.query, connect: mocks.connect },
}))
vi.mock('~~/server/utils/logger', () => ({ logError: mocks.logError }))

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
  mocks.connect.mockReset()
  mocks.logError.mockReset()
  // Caps, subscribers and listener state live at module level: reload it.
  vi.resetModules()
  sse = await import('~~/server/utils/sseManager')
})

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
  function fakeClient() {
    const client = Object.assign(new EventEmitter(), {
      query: vi.fn().mockResolvedValue({}),
      release: vi.fn(),
    })
    return client
  }

  async function startListener() {
    const client = fakeClient()
    mocks.connect.mockResolvedValue(client as unknown as PoolClient)
    await sse.startSSEPostgresListener()
    return client
  }

  function notify(client: EventEmitter, payload: unknown) {
    client.emit('notification', {
      channel: 'recuento_sse',
      payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
    })
  }

  it('listens on the recuento_sse channel', async () => {
    const client = await startListener()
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
    expect(mocks.connect).toHaveBeenCalledTimes(1)
  })

  it('logs a failed start and allows a retry', async () => {
    const error = new Error('no connection')
    mocks.connect.mockRejectedValueOnce(error)
    await sse.startSSEPostgresListener()
    expect(mocks.logError).toHaveBeenCalledWith('sse.listener.start', error)

    const client = await startListener()
    expect(mocks.connect).toHaveBeenCalledTimes(2)
    expect(client.query).toHaveBeenCalledWith('LISTEN recuento_sse')
  })

  it('releases the listener client and calls shutdown handlers on shutdown', async () => {
    const client = await startListener()
    const onShutdown = vi.fn()
    sse.onSSEShutdown(onShutdown)

    sse.broadcastSSEShutdown()
    await flush()

    expect(onShutdown).toHaveBeenCalledTimes(1)
    expect(client.query).toHaveBeenCalledWith('UNLISTEN recuento_sse')
    expect(client.release).toHaveBeenCalledTimes(1)

    // Handlers run once: a second shutdown does not call them again.
    sse.broadcastSSEShutdown()
    expect(onShutdown).toHaveBeenCalledTimes(1)
  })
})
