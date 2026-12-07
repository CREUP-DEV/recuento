import type { SSENamedEvent, UseSSEConnectionOptions } from '@/composables/useSSEConnection'

/** What a subscriber of the vote event bus receives: a named event or `connected`. */
export type VoteBusEvent = SSENamedEvent | 'connected'

/**
 * Upper bound, in ms, of the random wait before a public page refetches after
 * an event, so a room of phones does not send the same GET in the same 10 ms.
 */
export const VOTE_REFETCH_SPREAD_MS = 1000

const DEFAULT_VOTE_STREAM_URL = '/api/sse/votes'
const DEFAULT_IDLE_CLOSE_MS = 1000

/**
 * True for the `connected` the bus hands to a subscriber that joins while the
 * stream is already up. Such a subscriber missed nothing that its own first
 * load would not see, so a page that already reloads at mount can skip it.
 * Gap guards (liveVoteState, activeVoteEvents) must refetch on it anyway.
 */
export function isReplayedVoteConnection(data: unknown): boolean {
  return typeof data === 'object' && data !== null && (data as { replay?: unknown }).replay === true
}

export interface VoteEventSubscriber {
  /**
   * Every event of the shared stream. The payload object is shared by all
   * subscribers: treat it as read-only.
   */
  onEvent(type: VoteBusEvent, data: unknown): void
  /** A real reconnection after THIS subscriber already saw a connection. */
  onReconnect?(): void
  onConnectionChange?(connected: boolean): void
}

export interface VoteEventBusClient {
  connect(): void
  disconnect(): void
  reconnect(): void
}

export interface VoteEventBusDeps {
  createClient: (options: UseSSEConnectionOptions) => VoteEventBusClient
  /** The stream URL. Never filtered by vote: every page shares it. */
  url?: string
  /** How long the stream stays open with no subscriber (a page change). */
  idleCloseMs?: number
  /** Draws the tab's share of the refetch spread; Math.random by default. */
  random?: () => number
}

export interface VoteEventBus {
  /** Starts the stream if needed; returns an idempotent unsubscribe. */
  subscribe(subscriber: VoteEventSubscriber): () => void
  reconnect(): void
  isConnected(): boolean
  /** This tab's random delay in [0, maxMs), the same share for every call. */
  spreadDelay(maxMs: number): number
  subscriberCount(): number
  dispose(): void
}

interface SubscriberEntry {
  subscriber: VoteEventSubscriber
  /** Has seen a `connected`, real or replayed. */
  seen: boolean
  /** Last state reported through onConnectionChange. */
  connected: boolean
}

/**
 * One SSE stream shared by every consumer of a tab. A subscriber that joins
 * while the stream is up gets the last `connected` again, flagged
 * `{ replay: true }`, so each subscriber sees a first connection; a real
 * reconnection reaches every subscriber as `connected`, plus onReconnect for
 * those that had already seen one.
 */
export function createVoteEventBus(deps: VoteEventBusDeps): VoteEventBus {
  const url = deps.url ?? DEFAULT_VOTE_STREAM_URL
  const idleCloseMs = deps.idleCloseMs ?? DEFAULT_IDLE_CLOSE_MS
  const spreadShare = (deps.random ?? Math.random)()

  // Keyed by a token per subscribe() call, so one subscriber object can join
  // twice and each unsubscribe removes only its own entry.
  const entries = new Map<symbol, SubscriberEntry>()
  let client: VoteEventBusClient | null = null
  // The client was told to connect and was not disconnected since.
  let running = false
  // The client reports an open stream (onConnectionStateChange).
  let streamOpen = false
  // The current stream's `connected` went out: replays are possible.
  let ready = false
  let lastConnected: unknown = null
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let disposed = false

  function call(fn: () => void) {
    try {
      fn()
    } catch (error) {
      // One broken subscriber must not starve the others.
      console.error('[voteEventBus] subscriber failed', error)
    }
  }

  function setEntryConnected(token: symbol, entry: SubscriberEntry, connected: boolean) {
    if (entry.connected === connected || !entries.has(token)) return
    entry.connected = connected
    call(() => entry.subscriber.onConnectionChange?.(connected))
  }

  function onConnectionStateChange(connected: boolean) {
    streamOpen = connected
    // The way up is announced by the `connected` event, which follows at once.
    if (connected) return
    ready = false
    for (const [token, entry] of [...entries]) setEntryConnected(token, entry, false)
  }

  function onConnected(data: unknown) {
    ready = true
    lastConnected = data
    for (const [token, entry] of [...entries]) {
      if (!entries.has(token)) continue
      const wasSeen = entry.seen
      entry.seen = true
      call(() => entry.subscriber.onEvent('connected', data))
      if (wasSeen && entries.has(token)) call(() => entry.subscriber.onReconnect?.())
      setEntryConnected(token, entry, true)
    }
  }

  function onEvent(type: VoteBusEvent, data: unknown) {
    if (type === 'connected') {
      onConnected(data)
      return
    }
    for (const [token, entry] of [...entries]) {
      if (!entries.has(token)) continue
      call(() => entry.subscriber.onEvent(type, data))
    }
  }

  function replayTo(token: symbol) {
    const entry = entries.get(token)
    if (!entry || entry.seen || !ready || !streamOpen) return
    entry.seen = true
    const replay =
      typeof lastConnected === 'object' && lastConnected !== null
        ? { ...lastConnected, replay: true }
        : { replay: true }
    call(() => entry.subscriber.onEvent('connected', replay))
    setEntryConnected(token, entry, true)
  }

  function clearIdleTimer() {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  function stopClient() {
    if (!client || !running) return
    running = false
    client.disconnect()
    // disconnect() reports the drop; reset in case the client did not.
    streamOpen = false
    ready = false
    lastConnected = null
  }

  function subscribe(subscriber: VoteEventSubscriber) {
    if (disposed) return () => {}
    const token = Symbol('vote-event-subscriber')
    entries.set(token, { subscriber, seen: false, connected: false })
    clearIdleTimer()

    if (!client) client = deps.createClient({ url, onEvent, onConnectionStateChange })
    if (!running) {
      running = true
      client.connect()
    } else if (ready) {
      // Delivered after subscribe() returns, so the caller can finish its
      // own setup first. A real `connected` that lands before it wins.
      queueMicrotask(() => replayTo(token))
    }
    // Connecting or reconnecting: the subscriber waits for the real `connected`.

    return () => {
      if (!entries.delete(token)) return
      if (entries.size === 0 && running && !idleTimer) {
        // Kept open briefly: the next page (vote page to projector) usually
        // subscribes again right away and reuses the stream.
        idleTimer = setTimeout(() => {
          idleTimer = null
          if (entries.size === 0) stopClient()
        }, idleCloseMs)
      }
    }
  }

  function reconnect() {
    // makeSSEClient.reconnect() also starts a stopped client: never open a
    // stream nobody listens to.
    if (!client || !running || entries.size === 0) return
    client.reconnect()
  }

  function spreadDelay(maxMs: number) {
    return maxMs > 0 ? spreadShare * maxMs : 0
  }

  function dispose() {
    disposed = true
    clearIdleTimer()
    entries.clear()
    stopClient()
  }

  return {
    subscribe,
    reconnect,
    isConnected: () => ready && streamOpen,
    spreadDelay,
    subscriberCount: () => entries.size,
    dispose,
  }
}
