<script setup lang="ts">
import { onKeyStroke, useFullscreen, useIdle, useMounted, useWakeLock } from '@vueuse/core'

// Full-screen view of one vote for the projected screen: no header, footer
// or page chrome, type that scales with the viewport, and the same live data
// as the vote page through one stream (no useActiveVote here).
definePageMeta({ layout: false })

const { t } = useI18n()
const localePath = useLocalePath()
const { formatNumber } = useLocaleFormatting()
const route = useRoute()
const eventParam = route.params.eventId as string
const voteParam = route.params.voteId as string

const {
  vote,
  status,
  retry,
  isOpen,
  minimumVotes,
  displayOptions,
  winnerIds,
  winnerOptions,
  tiedOptions,
  totalVotes,
  voteName,
  event,
  votePath,
  announcement,
  connectionState,
  reconnect,
} = await useLiveVotePage(eventParam, voteParam, { refetchSpread: false })

useSeoMeta({
  title: () => t('projector.pageTitle', { name: voteName.value }),
  robots: 'noindex',
})

// Fullscreen needs a user gesture, so it is a control, never automatic.
const { isFullscreen, isSupported: isFullscreenSupported, toggle } = useFullscreen()
// Shown only after mount: the server cannot tell whether fullscreen is
// available, so rendering it earlier breaks hydration. isSupported only checks
// that the API exists; fullscreenEnabled is false when a Permissions-Policy or
// an iframe without allowfullscreen blocks it.
const mounted = useMounted()
const canFullscreen = computed(
  () => mounted.value && isFullscreenSupported.value && document.fullscreenEnabled !== false
)

// Keep the projector laptop from dimming or sleeping mid-vote. vueuse takes
// the lock again when the tab comes back to the front.
const wakeLock = useWakeLock()
onMounted(() => {
  if (wakeLock.isSupported.value) wakeLock.request('screen').catch(() => {})
})
onBeforeUnmount(() => {
  wakeLock.release().catch(() => {})
})

// Controls and cursor fade out when the mouse rests; moving it, a key press
// or keyboard focus brings them back.
const { idle } = useIdle(3000)

function toggleFullscreen() {
  toggle().catch(() => {})
}

// Esc first leaves fullscreen (the browser handles that); some browsers also
// pass the key on, so ignore it right after fullscreen ends.
let fullscreenEndedAt = 0
watch(isFullscreen, (active) => {
  if (!active) fullscreenEndedAt = Date.now()
})

function exitProjector() {
  navigateTo(localePath(votePath.value))
}

onKeyStroke('Escape', () => {
  if (isFullscreen.value || Date.now() - fullscreenEndedAt < 500) return
  exitProjector()
})

onKeyStroke(['f', 'F'], (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
  if (canFullscreen.value) toggleFullscreen()
})
</script>

<template>
  <div
    class="bg-default text-default relative flex min-h-dvh flex-col px-[4vw] py-[4dvh]"
    :class="{ 'cursor-none': idle }"
  >
    <p class="sr-only" role="status">{{ announcement }}</p>

    <div
      role="toolbar"
      :aria-label="t('projector.controls')"
      class="fixed right-3 bottom-3 z-20 flex gap-2 transition-opacity duration-300 focus-within:opacity-100 sm:right-5 sm:bottom-5"
      :class="idle ? 'opacity-0' : 'opacity-100'"
    >
      <UButton
        v-if="canFullscreen"
        color="neutral"
        variant="soft"
        :icon="isFullscreen ? 'i-tabler-minimize' : 'i-tabler-maximize'"
        aria-keyshortcuts="F"
        @click="toggleFullscreen"
      >
        {{ isFullscreen ? t('projector.exitFullscreen') : t('projector.enterFullscreen') }}
      </UButton>
      <UButton
        color="neutral"
        variant="soft"
        icon="i-tabler-x"
        :to="localePath(votePath)"
        aria-keyshortcuts="Escape"
      >
        {{ t('projector.exit') }}
      </UButton>
    </div>

    <template v-if="vote">
      <header class="flex flex-wrap items-start justify-between gap-x-[4vw] gap-y-4">
        <div class="min-w-0 flex-1">
          <p v-if="event" class="projector-eyebrow text-muted truncate font-medium">
            {{ event.name }}
          </p>
          <h1 class="projector-title font-heading font-bold tracking-tight text-balance">
            {{ voteName }}
          </h1>
          <div class="mt-[1.5dvh] flex flex-wrap items-center gap-4">
            <VoteStatus :open="isOpen" size="xl" />
            <LiveConnectionStatus :state="connectionState" large @retry="reconnect" />
          </div>
        </div>

        <div class="text-right">
          <p class="projector-eyebrow text-muted">{{ t('votes.total') }}</p>
          <p class="projector-total font-mono font-bold tabular-nums">
            {{ formatNumber(totalVotes) }}
          </p>
        </div>
      </header>

      <div
        v-if="!isOpen && winnerOptions.length > 0"
        class="mt-[3dvh] flex flex-wrap items-center gap-[1.5vw]"
      >
        <span class="projector-eyebrow text-muted font-semibold tracking-wide uppercase">
          {{ t('votes.winners') }}
        </span>
        <span
          v-for="option in winnerOptions"
          :key="option.id"
          class="projector-winner bg-warning/5 text-warning ring-warning/25 inline-flex items-center gap-[0.4em] rounded-full px-[0.8em] py-[0.3em] font-semibold ring-1 ring-inset"
        >
          <UIcon name="i-tabler-trophy" class="size-[1em]" aria-hidden="true" />
          {{ option.label }}
        </span>
      </div>

      <div v-if="tiedOptions.length > 0" class="mt-[3dvh] flex flex-wrap items-center gap-[1.5vw]">
        <span class="projector-eyebrow text-highlighted font-semibold tracking-wide uppercase">
          {{ t('votes.tie') }}
        </span>
        <span
          v-for="option in tiedOptions"
          :key="option.id"
          class="projector-winner bg-muted text-highlighted ring-default inline-flex items-center gap-[0.4em] rounded-full px-[0.8em] py-[0.3em] font-semibold ring-1 ring-inset"
        >
          <UIcon name="i-tabler-equal" class="size-[1em]" aria-hidden="true" />
          {{ option.label }}
        </span>
      </div>

      <main class="mt-[4dvh] flex flex-1 flex-col justify-center">
        <ProjectorVoteChart
          v-if="displayOptions.length > 0"
          :options="displayOptions"
          :winner-ids="winnerIds"
          :is-open="isOpen"
        />
        <p v-else class="projector-eyebrow text-muted text-center">{{ t('votes.noVotes') }}</p>
      </main>

      <footer v-if="minimumVotes" class="projector-eyebrow text-muted mt-[3dvh]">
        {{ t('votes.minimumVotesInfo', { count: formatNumber(minimumVotes) }, minimumVotes) }}
      </footer>
    </template>

    <main v-else class="flex flex-1 items-center justify-center">
      <ErrorState class="w-full max-w-xl" :retrying="status === 'pending'" @retry="retry()" />
    </main>
  </div>
</template>

<style scoped>
/* Sizes follow the smaller of width and height, so a 16:9 projector, a 4:3
   one and a phone in landscape all fit. */
.projector-eyebrow {
  font-size: clamp(1rem, min(2.2vw, 3.2dvh), 2.5rem);
}

.projector-title {
  font-size: clamp(1.75rem, min(5vw, 8dvh), 7rem);
  line-height: 1.05;
}

.projector-total {
  font-size: clamp(2.5rem, min(7vw, 12dvh), 10rem);
  line-height: 1;
}

.projector-winner {
  font-size: clamp(1.125rem, min(2.8vw, 4dvh), 3rem);
}
</style>
