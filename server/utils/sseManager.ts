import { EventEmitter } from 'node:events'
import { Client } from 'pg'
import { databasePool } from '#db'
import { logError, logWarn } from './logger'
import type {
  VoteCountUpdateEvent,
  VoteStatusChangeEvent,
  VoteClosedEvent,
  ContentChangedEvent,
} from '~~/shared/types/sseEvents'

export interface SerializedSSEEvent {
  type: string
  voteId?: string
  json: string
}

const emitter = new EventEmitter()
emitter.setMaxListeners(0)
const NOTIFY_CHANNEL = 'recuento_sse'
const instanceId = `${process.pid}:${Math.random().toString(36).slice(2)}`
const RELAY_RECONNECT_BASE_MS = 1000
const RELAY_RECONNECT_MAX_MS = 30_000

// The relay holds its own connection, outside the pool. At most one client exists:
// a dropped one is cleared before a reconnect is scheduled.
let relayStarted = false
let relayShuttingDown = false
let relayClient: Client | null = null
let relayReconnectTimer: ReturnType<typeof setTimeout> | null = null
let relayFailedAttempts = 0

// ─── Connection tracking ──────────────────────────────────────────────────────

// At an assembly the whole room shares one public IP (venue Wi-Fi NAT), so the
// per-IP cap must leave room for every device in the hall. The process-wide cap
// is what protects this single instance from running out of sockets. Both can be
// changed through the environment; they are read once, when this module loads.
export const DEFAULT_SSE_MAX_CONNECTIONS_PER_IP = 500
export const DEFAULT_SSE_MAX_CONNECTIONS = 3000

/**
 * Reads a connection cap from `raw`, the value of the environment variable `name`.
 * Unset gives `fallback` silently; anything but a positive integer (an empty
 * string included) gives `fallback` and logs a warning.
 */
export function resolveSSEConnectionCap(
  name: string,
  raw: string | undefined,
  fallback: number
): number {
  if (raw === undefined) return fallback
  const value = raw.trim()
  const parsed = /^\d+$/.test(value) ? Number(value) : Number.NaN
  if (Number.isSafeInteger(parsed) && parsed > 0) return parsed
  logWarn('sse.config', { variable: name, value: raw, fallback })
  return fallback
}

const MAX_CONNECTIONS_PER_IP = resolveSSEConnectionCap(
  'SSE_MAX_CONNECTIONS_PER_IP',
  process.env.SSE_MAX_CONNECTIONS_PER_IP,
  DEFAULT_SSE_MAX_CONNECTIONS_PER_IP
)
const MAX_TOTAL_CONNECTIONS = resolveSSEConnectionCap(
  'SSE_MAX_CONNECTIONS',
  process.env.SSE_MAX_CONNECTIONS,
  DEFAULT_SSE_MAX_CONNECTIONS
)
const connectionsByIp = new Map<string, number>()
let totalConnections = 0

export function trackSSEConnection(ip: string): boolean {
  const current = connectionsByIp.get(ip) ?? 0
  if (current >= MAX_CONNECTIONS_PER_IP || totalConnections >= MAX_TOTAL_CONNECTIONS) return false
  connectionsByIp.set(ip, current + 1)
  totalConnections++
  return true
}

export function releaseSSEConnection(ip: string): void {
  const current = connectionsByIp.get(ip)
  if (current === undefined) return
  if (current <= 1) connectionsByIp.delete(ip)
  else connectionsByIp.set(ip, current - 1)
  totalConnections = Math.max(0, totalConnections - 1)
}

function emitLocal(data: SerializedSSEEvent) {
  emitter.emit('sse', data)
}

function publishSSEEvent(data: SerializedSSEEvent) {
  emitLocal(data)

  const payload = JSON.stringify({ ...data, origin: instanceId })
  void databasePool
    .query('SELECT pg_notify($1, $2)', [NOTIFY_CHANNEL, payload])
    .catch((error: unknown) => logError('sse.notify', error))
}

export function emitVoteUpdate(data: VoteCountUpdateEvent) {
  publishSSEEvent({ type: data.type, voteId: data.voteId, json: JSON.stringify(data) })
}

export function emitVoteStatusChange(data: VoteStatusChangeEvent) {
  publishSSEEvent({ type: data.type, voteId: data.voteId, json: JSON.stringify(data) })
}

export function emitVoteClosed(data: VoteClosedEvent) {
  publishSSEEvent({ type: data.type, voteId: data.voteId, json: JSON.stringify(data) })
}

export function emitContentChanged(data: ContentChangedEvent) {
  publishSSEEvent({ type: data.type, voteId: data.voteId, json: JSON.stringify(data) })
}

export function onSSEEvent(handler: (data: SerializedSSEEvent) => void) {
  emitter.on('sse', handler)
  return () => {
    emitter.off('sse', handler)
  }
}

export function getSSESubscriberCount() {
  return emitter.listenerCount('sse')
}

/** Delay before reconnect attempt `attempt` (0-based): doubles from 1 s up to 30 s, jittered to 50-100 %. */
export function getSSERelayReconnectDelay(attempt: number, random = Math.random()) {
  const ceiling = Math.min(RELAY_RECONNECT_MAX_MS, RELAY_RECONNECT_BASE_MS * 2 ** attempt)
  return Math.round(ceiling * (0.5 + random / 2))
}

function relayNotification(message: { payload?: string }) {
  if (!message.payload) return

  try {
    const payload = JSON.parse(message.payload) as SerializedSSEEvent & { origin?: string }
    if (payload.origin === instanceId) return
    if (!payload.type || !payload.json) return

    emitLocal({
      type: payload.type,
      voteId: payload.voteId,
      json: payload.json,
    })
  } catch (error) {
    logError('sse.notification.parse', error)
  }
}

/** Ends a client that is no longer the relay; it keeps a no-op error listener so a late error cannot crash the process. */
function discardRelayClient(client: Client) {
  client.removeAllListeners('notification')
  client.end().catch(() => {})
}

function scheduleRelayReconnect() {
  if (relayShuttingDown || relayReconnectTimer) return
  const delay = getSSERelayReconnectDelay(relayFailedAttempts)
  relayFailedAttempts++
  relayReconnectTimer = setTimeout(() => {
    relayReconnectTimer = null
    void connectRelay()
  }, delay)
  // A pending reconnect must not keep the process alive on shutdown.
  relayReconnectTimer.unref?.()
}

/** Handles a failure of `client`; only the current client counts, so error + end is one drop. */
function dropRelayClient(client: Client, logKey: string, error: unknown) {
  if (client !== relayClient) return
  relayClient = null
  logError(logKey, error)
  discardRelayClient(client)
  scheduleRelayReconnect()
}

async function connectRelay() {
  if (relayShuttingDown || relayClient) return

  // Same settings the pool gives its clients. TCP keepalive (first probe after 10 s idle)
  // lets the OS notice a silently dropped socket, which then surfaces as 'error'.
  const client = new Client({
    ...databasePool.options,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  })
  relayClient = client
  client.on('notification', relayNotification)
  client.on('error', (error) => dropRelayClient(client, 'sse.listener', error))
  client.on('end', () =>
    dropRelayClient(client, 'sse.listener', new Error('SSE relay connection ended'))
  )

  try {
    await client.connect()
    // Shutdown (or a drop) during connect already ended this client.
    if (client !== relayClient) return
    await client.query(`LISTEN ${NOTIFY_CHANNEL}`)
    if (client === relayClient) relayFailedAttempts = 0
  } catch (error) {
    dropRelayClient(client, 'sse.listener.start', error)
  }
}

/** Starts the cross-instance relay; it reconnects by itself until shutdown. */
export async function startSSEPostgresListener() {
  if (relayStarted || relayShuttingDown) return
  relayStarted = true
  await connectRelay()
}

// ─── Graceful shutdown ────────────────────────────────────────────────────────

const shutdownHandlers = new Set<() => void>()

export function onSSEShutdown(handler: () => void): () => void {
  shutdownHandlers.add(handler)
  return () => shutdownHandlers.delete(handler)
}

export function broadcastSSEShutdown() {
  for (const handler of shutdownHandlers) handler()
  shutdownHandlers.clear()
  relayShuttingDown = true
  if (relayReconnectTimer) {
    clearTimeout(relayReconnectTimer)
    relayReconnectTimer = null
  }
  if (relayClient) {
    // Closing the session drops the LISTEN with it.
    const client = relayClient
    relayClient = null
    discardRelayClient(client)
  }
}
