<script setup lang="ts">
import type { SSEConnectionState } from '@/composables/useSSEConnection'

const props = defineProps<{
  state: SSEConnectionState
}>()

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

watch(
  () => props.state,
  (state) => {
    clearOfflineTimer()
    if (state === 'connected') {
      isOffline.value = false
      return
    }
    if (import.meta.server) return
    offlineTimer = setTimeout(() => {
      offlineTimer = null
      isOffline.value = true
    }, OFFLINE_WARNING_DELAY_MS)
  },
  { immediate: true }
)

onBeforeUnmount(clearOfflineTimer)

const label = computed(() => {
  if (props.state === 'connected') return t('connection.live')
  if (isOffline.value) return t('connection.offline')
  return props.state === 'connecting' ? t('connection.connecting') : t('connection.reconnecting')
})
</script>

<template>
  <span
    role="status"
    class="inline-flex items-center gap-1.5 text-sm"
    :class="{
      'text-green-700 dark:text-green-400': state === 'connected',
      'text-muted': state === 'connecting' && !isOffline,
      'text-amber-700 dark:text-amber-400': state === 'reconnecting' && !isOffline,
      'rounded-full bg-amber-100 px-3 py-1 font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-200':
        isOffline,
    }"
  >
    <UIcon v-if="isOffline" name="i-tabler-wifi-off" class="size-4" aria-hidden="true" />
    <span v-else class="relative flex size-2" aria-hidden="true">
      <span
        v-if="state === 'connected'"
        class="animate-pulse-live absolute inline-flex size-full rounded-full bg-green-400 opacity-75"
      />
      <span
        class="relative inline-flex size-2 rounded-full"
        :class="{
          'bg-green-500': state === 'connected',
          'bg-gray-400': state === 'connecting',
          'animate-pulse bg-amber-500': state === 'reconnecting',
        }"
      />
    </span>
    {{ label }}
  </span>
</template>
