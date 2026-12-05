import type { SerializedSSEEvent } from '../../utils/sseManager'
import {
  onSSEEvent,
  onSSEShutdown,
  trackSSEConnection,
  releaseSSEConnection,
} from '../../utils/sseManager'

export default defineEventHandler(async (event) => {
  const ip =
    (event.node.req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ??
    event.node.req.socket.remoteAddress ??
    'unknown'

  // Validate before taking a connection slot: a throw after tracking would
  // never release it, and enough of them would lock the address out.
  const query = getQuery(event)
  const rawVoteId = typeof query.voteId === 'string' ? query.voteId : null
  if (rawVoteId !== null && !/^[a-z0-9]{20,32}$/.test(rawVoteId)) {
    throw createError({ statusCode: 400, message: 'Invalid voteId filter' })
  }
  const filterVoteId = rawVoteId

  if (!trackSSEConnection(ip)) {
    throw createError({ statusCode: 429, message: 'Too many SSE connections' })
  }

  setResponseHeaders(event, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-store, must-revalidate',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })

  const writer = event.node.res

  writer.write(`event: connected\ndata: ${JSON.stringify({ timestamp: Date.now() })}\n\n`)

  const heartbeat = setInterval(() => {
    try {
      writer.write(`: heartbeat ${Date.now()}\n\n`)
    } catch {
      clearInterval(heartbeat)
    }
  }, 30_000)

  const handler = (data: SerializedSSEEvent) => {
    if (filterVoteId && data.voteId && data.voteId !== filterVoteId) return
    try {
      writer.write(`event: ${data.type}\ndata: ${data.json}\n\n`)
    } catch {
      // Client disconnected
    }
  }

  const unsubscribeSSE = onSSEEvent(handler)

  await new Promise<void>((resolve) => {
    // Shutdown and the client closing can both fire for the same stream:
    // release everything exactly once.
    let cleaned = false
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      clearInterval(heartbeat)
      unsubscribeSSE()
      unsubscribeShutdown()
      releaseSSEConnection(ip)
      resolve()
    }

    const unsubscribeShutdown = onSSEShutdown(() => {
      try {
        writer.end()
      } catch {
        // Already closed
      }
      cleanup()
    })

    event.node.req.once('close', cleanup)
  })
})
