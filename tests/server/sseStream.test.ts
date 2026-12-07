import { EventEmitter } from 'node:events'
import { createEvent, type H3Error } from 'h3'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SerializedSSEEvent } from '~~/server/utils/sseManager'

const mocks = vi.hoisted(() => ({
  trackSSEConnection: vi.fn<(ip: string) => boolean>(),
  releaseSSEConnection: vi.fn<(ip: string) => void>(),
  eventHandlers: new Set<(data: SerializedSSEEvent) => void>(),
  shutdownHandlers: new Set<() => void>(),
}))

vi.mock('~~/server/utils/sseManager', () => ({
  trackSSEConnection: mocks.trackSSEConnection,
  releaseSSEConnection: mocks.releaseSSEConnection,
  onSSEEvent: (handler: (data: SerializedSSEEvent) => void) => {
    mocks.eventHandlers.add(handler)
    return () => mocks.eventHandlers.delete(handler)
  },
  onSSEShutdown: (handler: () => void) => {
    mocks.shutdownHandlers.add(handler)
    return () => mocks.shutdownHandlers.delete(handler)
  },
}))

const { openVotesSSEStream, isSSEConsumerTooSlow, SSE_MAX_BUFFERED_BYTES } =
  await import('~~/server/utils/sseStream')

const VOTE_ID = 'abcdefghijklmnopqrstuvwx'
const OTHER_VOTE_ID = 'zyxwvutsrqponmlkjihgfedc'

class FakeRequest extends EventEmitter {
  method = 'GET'
  destroyed = false
  socket = { remoteAddress: '192.0.2.10' }
  constructor(
    public url: string,
    public headers: Record<string, string> = {}
  ) {
    super()
  }
}

class FakeResponse extends EventEmitter {
  headers: Record<string, unknown> = {}
  frames: string[] = []
  writableLength = 0
  destroyed = false
  headersSent = false
  writableEnded = false
  setHeader = vi.fn((name: string, value: unknown) => {
    this.headers[name.toLowerCase()] = value
  })
  write = vi.fn((chunk: string) => {
    this.headersSent = true
    this.frames.push(chunk)
    return true
  })
  end = vi.fn(() => {
    this.writableEnded = true
  })
  destroy = vi.fn(() => {
    this.destroyed = true
    queueMicrotask(() => this.emit('close'))
  })
}

function openStream(url = '/api/sse/votes', headers: Record<string, string> = {}) {
  const req = new FakeRequest(url, headers)
  const res = new FakeResponse()
  const event = createEvent(req as unknown as IncomingMessage, res as unknown as ServerResponse)
  let settled = false
  const done = openVotesSSEStream(event).finally(() => {
    settled = true
  })
  return { req, res, done, isSettled: () => settled }
}

function emit(data: SerializedSSEEvent) {
  for (const handler of [...mocks.eventHandlers]) handler(data)
}

function frame(type: string, voteId?: string) {
  return { type, voteId, json: JSON.stringify({ type, voteId }) }
}

async function flush() {
  for (let i = 0; i < 5; i++) await Promise.resolve()
}

beforeEach(() => {
  vi.useFakeTimers()
  mocks.trackSSEConnection.mockReset()
  mocks.trackSSEConnection.mockReturnValue(true)
  mocks.releaseSSEConnection.mockReset()
  mocks.eventHandlers.clear()
  mocks.shutdownHandlers.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('isSSEConsumerTooSlow', () => {
  it('allows up to 256 KiB buffered and refuses one byte more', () => {
    expect(SSE_MAX_BUFFERED_BYTES).toBe(256 * 1024)
    expect(isSSEConsumerTooSlow(0)).toBe(false)
    expect(isSSEConsumerTooSlow(SSE_MAX_BUFFERED_BYTES)).toBe(false)
    expect(isSSEConsumerTooSlow(SSE_MAX_BUFFERED_BYTES + 1)).toBe(true)
  })
})

describe('openVotesSSEStream', () => {
  it('answers 429 when the connection caps refuse a slot', async () => {
    mocks.trackSSEConnection.mockReturnValue(false)
    const { done, res } = openStream()
    await expect(done).rejects.toMatchObject({ statusCode: 429 } satisfies Partial<H3Error>)
    expect(mocks.releaseSSEConnection).not.toHaveBeenCalled()
    expect(res.write).not.toHaveBeenCalled()
    expect(mocks.eventHandlers.size).toBe(0)
  })

  it('counts the connection against the first X-Forwarded-For address', () => {
    openStream('/api/sse/votes', { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })
    expect(mocks.trackSSEConnection).toHaveBeenCalledWith('203.0.113.7')
  })

  it('falls back to the socket address without X-Forwarded-For', () => {
    openStream()
    expect(mocks.trackSSEConnection).toHaveBeenCalledWith('192.0.2.10')
  })

  it('sets the stream headers and writes the connected frame first', () => {
    vi.setSystemTime(1_700_000_000_000)
    const { res } = openStream()
    expect(res.headers).toMatchObject({
      'content-type': 'text/event-stream',
      'cache-control': 'no-cache, no-store, must-revalidate',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    expect(res.frames).toEqual([
      `event: connected\ndata: ${JSON.stringify({ timestamp: 1_700_000_000_000 })}\n\n`,
    ])
  })

  it('sends a named ping every 20 s', () => {
    const { res } = openStream()
    vi.advanceTimersByTime(19_999)
    expect(res.frames).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(res.frames).toHaveLength(2)
    expect(res.frames[1]).toBe('event: ping\ndata: {}\n\n')
    vi.advanceTimersByTime(20_000)
    expect(res.frames).toHaveLength(3)
  })

  it('forwards every event without a filter', () => {
    const { res } = openStream()
    const data = frame('vote-count-update', OTHER_VOTE_ID)
    emit(data)
    expect(res.frames.at(-1)).toBe(`event: vote-count-update\ndata: ${data.json}\n\n`)
  })

  // The old per-vote filter is gone: a query string changes nothing.
  it('ignores a voteId query and forwards every vote', () => {
    const { res } = openStream(`/api/sse/votes?voteId=${VOTE_ID}`)
    emit(frame('vote-count-update', OTHER_VOTE_ID))
    emit(frame('vote-count-update', VOTE_ID))
    expect(res.frames).toHaveLength(3)
    expect(mocks.trackSSEConnection).toHaveBeenCalledOnce()
  })

  it.each(['req', 'res'] as const)(
    'releases the slot once when the %s closes, however often close fires',
    async (side) => {
      const stream = openStream()
      const target = side === 'req' ? stream.req : stream.res
      target.emit('close')
      target.emit('close')
      stream.req.emit('close')
      stream.res.emit('close')
      await stream.done

      expect(mocks.releaseSSEConnection).toHaveBeenCalledTimes(1)
      expect(mocks.releaseSSEConnection).toHaveBeenCalledWith('192.0.2.10')
      expect(mocks.eventHandlers.size).toBe(0)
      expect(mocks.shutdownHandlers.size).toBe(0)
      expect(stream.req.listenerCount('close')).toBe(0)
      expect(stream.res.listenerCount('close')).toBe(0)

      vi.advanceTimersByTime(60_000)
      expect(stream.res.frames).toHaveLength(1)
    }
  )

  it('ends the response and releases the slot once on shutdown', async () => {
    const stream = openStream()
    for (const handler of [...mocks.shutdownHandlers]) handler()
    stream.req.emit('close')
    stream.res.emit('close')
    await stream.done

    expect(stream.res.end).toHaveBeenCalledTimes(1)
    expect(mocks.releaseSSEConnection).toHaveBeenCalledTimes(1)
    expect(mocks.eventHandlers.size).toBe(0)
  })

  it('stays open until something closes it', async () => {
    const stream = openStream()
    vi.advanceTimersByTime(120_000)
    await flush()
    expect(stream.isSettled()).toBe(false)
    expect(mocks.releaseSSEConnection).not.toHaveBeenCalled()
    stream.req.emit('close')
    await stream.done
  })

  it('drops a consumer that has more than 256 KiB unsent and writes nothing after', async () => {
    const stream = openStream()
    stream.res.writableLength = SSE_MAX_BUFFERED_BYTES
    emit(frame('vote-count-update', VOTE_ID))
    expect(stream.res.destroy).not.toHaveBeenCalled()

    stream.res.writableLength = SSE_MAX_BUFFERED_BYTES + 1
    emit(frame('vote-count-update', VOTE_ID))
    expect(stream.res.destroy).toHaveBeenCalledTimes(1)
    expect(mocks.releaseSSEConnection).toHaveBeenCalledTimes(1)
    await stream.done

    const written = stream.res.frames.length
    emit(frame('vote-count-update', VOTE_ID))
    vi.advanceTimersByTime(60_000)
    expect(stream.res.frames).toHaveLength(written)
    // The 'close' that destroy() causes does not release a second time.
    await flush()
    expect(mocks.releaseSSEConnection).toHaveBeenCalledTimes(1)
  })

  it('drops a consumer whose ping backs up past the limit', async () => {
    const stream = openStream()
    stream.res.writableLength = SSE_MAX_BUFFERED_BYTES + 1
    vi.advanceTimersByTime(20_000)
    expect(stream.res.destroy).toHaveBeenCalledTimes(1)
    await stream.done
    expect(mocks.releaseSSEConnection).toHaveBeenCalledTimes(1)
  })

  it('releases the slot when a write throws', async () => {
    const stream = openStream()
    stream.res.write.mockImplementationOnce(() => {
      throw new Error('write after end')
    })
    emit(frame('vote-count-update', VOTE_ID))
    await stream.done
    expect(mocks.releaseSSEConnection).toHaveBeenCalledTimes(1)
  })

  it('releases at once a client that left before the stream opened', async () => {
    const req = new FakeRequest('/api/sse/votes')
    const res = new FakeResponse()
    res.destroyed = true
    const event = createEvent(req as unknown as IncomingMessage, res as unknown as ServerResponse)

    await openVotesSSEStream(event)

    expect(mocks.releaseSSEConnection).toHaveBeenCalledTimes(1)
    expect(res.write).not.toHaveBeenCalled()
    expect(mocks.eventHandlers.size).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(res.write).not.toHaveBeenCalled()
  })
})
