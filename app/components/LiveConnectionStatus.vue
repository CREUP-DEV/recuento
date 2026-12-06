<script setup lang="ts">
import type { SSEConnectionState } from '@/composables/useSSEConnection'

const props = defineProps<{
  state: SSEConnectionState
  /** Larger text for the projector. */
  large?: boolean
}>()

// Shown with the offline warning: reconnect now instead of waiting out the backoff.
const emit = defineEmits<{ retry: [] }>()

const { t } = useI18n()

// Short drops (a deploy, a Wi-Fi blip) recover in a few seconds. Only once the
// outage lasts does the screen say the figures may be out of date, so the
// projected results never look live while they are frozen. That includes a
// first connection that never succeeds (server down, connection cap reached).
const OFFLINE_WARNING_DELAY_MS = 8000

const isOffline = ref(false)
let offlineTimer: ReturnType<typeof setTimeout> | null = null

function clearOfflineTimer() {
  if (offlineTimer) {
    clearTimeout(offlineTimer)
    offlineTimer = null
  }
}

function startOfflineTimer() {
  clearOfflineTimer()
  if (import.meta.server) return
  offlineTimer = setTimeout(() => {
    offlineTimer = null
    isOffline.value = true
  }, OFFLINE_WARNING_DELAY_MS)
}

watch(
  () => props.state,
  (state) => {
    clearOfflineTimer()
    if (state === 'connected') {
      isOffline.value = false
      return
    }
    startOfflineTimer()
  },
  { immediate: true }
)

// The state may not change while the new attempt runs, so show it as
// reconnecting again and give it the same grace period.
function retry() {
  emit('retry')
  if (props.state === 'connected') return
  isOffline.value = false
  startOfflineTimer()
}

onBeforeUnmount(clearOfflineTimer)

const label = computed(() => {
  if (props.state === 'connected') return t('connection.live')
  if (isOffline.value) return t('connection.offline')
  return props.state === 'connecting' ? t('connection.connecting') : t('connection.reconnecting')
})
</script>

<template>
  <span class="inline-flex flex-wrap items-center gap-2">
    <span
      role="status"
      class="inline-flex items-center gap-1.5"
      :class="{
        'text-sm': !large,
        'text-lg': large,
        'text-success': state === 'connected',
        'text-muted': state === 'connecting' && !isOffline,
        'text-warning': state === 'reconnecting' && !isOffline,
        'bg-warning/10 text-warning rounded-full px-3 py-1 font-medium': isOffline,
      }"
    >
      <UIcon v-if="isOffline" name="i-tabler-wifi-off" class="size-4" aria-hidden="true" />
      <span v-else class="relative flex size-2" aria-hidden="true">
        <span
          v-if="state === 'connected'"
          class="animate-pulse-live bg-success absolute inline-flex size-full rounded-full opacity-75"
        />
        <span
          class="relative inline-flex size-2 rounded-full"
          :class="{
            'bg-success': state === 'connected',
            'bg-gray-400': state === 'connecting',
            'bg-warning animate-pulse': state === 'reconnecting',
          }"
        />
      </span>
      {{ label }}
    </span>
    <UButton
      v-if="isOffline"
      size="xs"
      color="neutral"
      variant="outline"
      icon="i-tabler-refresh"
      @click="retry"
    >
      {{ t('connection.retry') }}
    </UButton>
  </span>
</template>
