export type SSENamedEvent =
  | 'vote-count-update'
  | 'vote-status-change'
  | 'vote-closed'
  | 'content-changed'

export type SSEEventHandler = (type: SSENamedEvent | 'connected', data: unknown) => void

export type SSEConnectionState = 'connecting' | 'connected' | 'reconnecting'

export interface UseSSEConnectionOptions {
  url: string | (() => string)
  onEvent: SSEEventHandler
  onConnectionStateChange?: (connected: boolean) => void
  /**
   * Called when the stream comes back after a drop. Events sent while it was
   * down are lost, so pages that only react to events should reload here.
   */
  onReconnect?: () => void
}

const NAMED_EVENTS: SSENamedEvent[] = [
  'vote-count-update',
  'vote-status-change',
  'vote-closed',
  'content-changed',
]

// The server sends a `ping` event every 20 s (server/utils/sseStream.ts).
// A connection that has carried nothing for this long is dead even if the
// browser still reports it open: a Wi-Fi drop or a phone waking from sleep
// can leave a half-open TCP connection that never fires `error`.
const STALE_CONNECTION_MS = 50_000
const INITIAL_RECONNECT_DELAY_MS = 1000
const MAX_RECONNECT_DELAY_MS = 30_000
// When the venue Wi-Fi comes back, every phone in the room fires `online` at
// the same moment: spread their reconnections over this window.
const ONLINE_RECONNECT_JITTER_MS = 2000

export function makeSSEClient(opts: UseSSEConnectionOptions) {
  let eventSource: EventSource | null = null
  let reconnectTimeout: ReturnType<typeof setTimeout> | null = null
  let watchdogTimeout: ReturnType<typeof setTimeout> | null = null
  let onlineTimeout: ReturnType<typeof setTimeout> | null = null
  let reconnectDelay = INITIAL_RECONNECT_DELAY_MS
  let stopped = false
  let connected = false
  let hasConnected = false
  let lastMessageAt = 0
  let browserListenersAttached = false

  function setConnected(value: boolean) {
    if (connected === value) return
    connected = value
    opts.onConnectionStateChange?.(value)
  }

  function clearTimers() {
    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout)
      reconnectTimeout = null
    }
    if (watchdogTimeout) {
      clearTimeout(watchdogTimeout)
      watchdogTimeout = null
    }
    clearOnlineTimeout()
  }

  function clearOnlineTimeout() {
    if (onlineTimeout) {
      clearTimeout(onlineTimeout)
      onlineTimeout = null
    }
  }

  function closeEventSource() {
    eventSource?.close()
    eventSource = null
  }

  function armWatchdog() {
    lastMessageAt = Date.now()
    if (watchdogTimeout) clearTimeout(watchdogTimeout)
    watchdogTimeout = setTimeout(() => {
      watchdogTimeout = null
      // Silent for too long: drop it and reconnect straight away.
      restart()
    }, STALE_CONNECTION_MS)
  }

  function scheduleReconnect() {
    // A pending `online` restart reopens the stream anyway.
    if (stopped || reconnectTimeout || onlineTimeout) return
    const jitter = 0.75 + Math.random() * 0.5
    reconnectTimeout = setTimeout(() => {
      reconnectTimeout = null
      reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY_MS)
      open()
    }, reconnectDelay * jitter)
  }

  function open() {
    if (stopped) return
    closeEventSource()
    const url = typeof opts.url === 'function' ? opts.url() : opts.url
    const source = new EventSource(url)
    eventSource = source

    source.addEventListener('connected', (e) => {
      reconnectDelay = INITIAL_RECONNECT_DELAY_MS
      // Already back: the restart armed by `online` would only drop it.
      clearOnlineTimeout()
      armWatchdog()
      setConnected(true)
      const isReconnect = hasConnected
      hasConnected = true
      try {
        opts.onEvent('connected', JSON.parse((e as MessageEvent).data))
      } catch {
        /* ignore */
      }
      if (isReconnect) opts.onReconnect?.()
    })

    source.addEventListener('ping', () => armWatchdog())

    for (const name of NAMED_EVENTS) {
      source.addEventListener(name, (e) => {
        armWatchdog()
        try {
          opts.onEvent(name, JSON.parse((e as MessageEvent).data))
        } catch {
          /* ignore */
        }
      })
    }

    source.onerror = () => {
      // A stale source can still report an error after it was replaced.
      if (eventSource !== source) return
      if (watchdogTimeout) {
        clearTimeout(watchdogTimeout)
        watchdogTimeout = null
      }
      setConnected(false)
      closeEventSource()
      scheduleReconnect()
    }
  }

  // Reconnect now, without waiting for the backoff.
  function restart() {
    if (stopped) return
    clearTimers()
    reconnectDelay = INITIAL_RECONNECT_DELAY_MS
    setConnected(false)
    open()
  }

  function isStale() {
    return !connected || Date.now() - lastMessageAt > STALE_CONNECTION_MS
  }

  // Back online, or the tab came back to the front (a phone unlocked, a
  // projector laptop woken up): don't sit out the backoff or a dead socket.
  // `online` restarts even a connection that looks fresh, since a socket that
  // died while offline can stay silent for up to STALE_CONNECTION_MS, but
  // after a random 0-2 s instead of at once, so a room of phones does not
  // reconnect in the same instant. The pending backoff is dropped so the two
  // timers never open two streams; a `connected` during the wait cancels it.
  function onOnline() {
    if (stopped || onlineTimeout) return
    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout)
      reconnectTimeout = null
    }
    onlineTimeout = setTimeout(() => {
      onlineTimeout = null
      restart()
    }, Math.random() * ONLINE_RECONNECT_JITTER_MS)
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'visible' && isStale()) restart()
  }

  // Restored from the back/forward cache: the old stream is gone.
  function onPageShow(e: PageTransitionEvent) {
    if (e.persisted) restart()
  }

  function attachBrowserListeners() {
    if (browserListenersAttached || typeof window === 'undefined') return
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('pageshow', onPageShow)
    browserListenersAttached = true
  }

  function detachBrowserListeners() {
    if (!browserListenersAttached) return
    window.removeEventListener('online', onOnline)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pageshow', onPageShow)
    browserListenersAttached = false
  }

  function connect() {
    stopped = false
    attachBrowserListeners()
    open()
  }

  function disconnect() {
    stopped = true
    detachBrowserListeners()
    clearTimers()
    closeEventSource()
    setConnected(false)
  }

  function reconnect() {
    stopped = false
    attachBrowserListeners()
    restart()
  }

  return { connect, disconnect, reconnect }
}
