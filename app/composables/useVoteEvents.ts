import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { makeSSEClient, type SSEConnectionState } from '@/composables/useSSEConnection'
import {
  createVoteEventBus,
  type VoteEventBus,
  type VoteEventSubscriber,
} from '@/utils/voteEventBus'

// One stream per tab, shared by every page and composable (see voteEventBus.ts).
// Created on first use in the browser only: on the server nothing subscribes.
let _voteEventBus: VoteEventBus | null = null

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    _voteEventBus?.dispose()
    _voteEventBus = null
  })
}

export function getVoteEventBus(): VoteEventBus {
  if (!_voteEventBus) {
    _voteEventBus = createVoteEventBus({ createClient: (options) => makeSSEClient(options) })
  }
  return _voteEventBus
}

/** Subscribes outside a component (call it client-side only). */
export function subscribeToVoteEvents(subscriber: VoteEventSubscriber): () => void {
  return getVoteEventBus().subscribe(subscriber)
}

/**
 * Subscribes a component to the shared vote stream from mount to unmount.
 * Subscribing only in onMounted is deliberate: the refs start disconnected so
 * SSR and hydration agree, and callers may seed state during setup knowing no
 * event can arrive before mount.
 */
export function useVoteEvents(subscriber: VoteEventSubscriber) {
  const isConnected = ref(false)
  const hasConnected = ref(false)
  const connectionState = computed<SSEConnectionState>(() => {
    if (isConnected.value) return 'connected'
    return hasConnected.value ? 'reconnecting' : 'connecting'
  })

  let unsubscribe: (() => void) | null = null

  onMounted(() => {
    // Handlers are read at call time, so a caller may swap them later.
    unsubscribe = subscribeToVoteEvents({
      onEvent: (type, data) => subscriber.onEvent(type, data),
      onReconnect: () => subscriber.onReconnect?.(),
      onConnectionChange(connected) {
        isConnected.value = connected
        if (connected) hasConnected.value = true
        subscriber.onConnectionChange?.(connected)
      },
    })
  })

  onBeforeUnmount(() => {
    unsubscribe?.()
    unsubscribe = null
  })

  return {
    isConnected,
    connectionState,
    /** Drops the shared stream and opens it again now (the retry button). */
    reconnect() {
      if (import.meta.client) getVoteEventBus().reconnect()
    },
    /** This tab's random share of `maxMs`; 0 on the server. */
    spreadDelay(maxMs: number) {
      return import.meta.client ? getVoteEventBus().spreadDelay(maxMs) : 0
    },
  }
}
