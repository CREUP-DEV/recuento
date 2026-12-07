import { createError, setResponseHeaders, type H3Event } from 'h3'
import {
  onSSEEvent,
  onSSEShutdown,
  releaseSSEConnection,
  trackSSEConnection,
  type SerializedSSEEvent,
} from './sseManager'

// The client treats 50 s without any event as a dead connection.
const SSE_PING_INTERVAL_MS = 20_000

/**
 * Bytes a stream may hold unsent (Node's buffer plus the socket's) before its
 * client counts as too slow. NGINX does not buffer `/api/sse/`, so a phone that
 * went to sleep with the stream open backs up into this process's memory.
 */
export const SSE_MAX_BUFFERED_BYTES = 256 * 1024

export function isSSEConsumerTooSlow(writableLength: number): boolean {
  return writableLength > SSE_MAX_BUFFERED_BYTES
}

function getSSEClientIp(event: H3Event): string {
  const forwarded = event.node.req.headers['x-forwarded-for']
  const first = typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined
  return first ?? event.node.req.socket.remoteAddress ?? 'unknown'
}

/**
 * Serves `/api/sse/votes`: every vote event, a `connected` frame first and a
 * named `ping` every 20 s. Resolves once the stream is closed, after its
 * connection slot has been released exactly once.
 */
export async function openVotesSSEStream(event: H3Event): Promise<void> {
  const ip = getSSEClientIp(event)

  // Nothing may throw once the slot is taken: it would never be released,
  // and enough of them would lock the address out.
  if (!trackSSEConnection(ip)) {
    throw createError({ statusCode: 429, message: 'Too many SSE connections' })
  }

  setResponseHeaders(event, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })

  const req = event.node.req
  const res = event.node.res

  let resolveClosed!: () => void
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve
  })

  // The client closing, the response closing, shutdown and a slow-consumer
  // drop can all fire for the same stream: release everything exactly once.
  let cleaned = false
  let heartbeat: ReturnType<typeof setInterval> | undefined
  const cleanup = () => {
    if (cleaned) return
    cleaned = true
    if (heartbeat) clearInterval(heartbeat)
    unsubscribeEvents()
    unsubscribeShutdown()
    req.off('close', cleanup)
    res.off('close', cleanup)
    releaseSSEConnection(ip)
    resolveClosed()
  }

  const send = (frame: string) => {
    if (cleaned) return
    try {
      res.write(frame)
    } catch {
      cleanup()
      return
    }
    if (isSSEConsumerTooSlow(res.writableLength)) {
      res.destroy()
      cleanup()
    }
  }

  // Everything that can end the stream is attached before the first write,
  // so a cleanup from that write finds every listener in place.
  const unsubscribeEvents = onSSEEvent((data: SerializedSSEEvent) => {
    send(`event: ${data.type}\ndata: ${data.json}\n\n`)
  })
  const unsubscribeShutdown = onSSEShutdown(() => {
    try {
      res.end()
    } catch {
      // Already closed
    }
    cleanup()
  })
  req.once('close', cleanup)
  res.once('close', cleanup)

  // A client that left while earlier middleware was still running has already
  // emitted 'close', which would never fire again and keep the slot forever.
  // Only the response says so: `req.destroyed` can also mean its body was read.
  if (res.destroyed) {
    cleanup()
    return closed
  }

  send(`event: connected\ndata: ${JSON.stringify({ timestamp: Date.now() })}\n\n`)

  // A named event, not an SSE comment: comments keep proxies from timing the
  // stream out but never reach page scripts, and the client watchdog
  // (app/composables/useSSEConnection.ts) needs to see the stream is alive.
  if (!cleaned)
    heartbeat = setInterval(() => send(`event: ping\ndata: {}\n\n`), SSE_PING_INTERVAL_MS)

  return closed
}
