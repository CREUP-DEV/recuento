<script setup lang="ts">
import { useActiveVote, type ActiveVoteData } from '@/composables/useActiveVote'
import { useVoteEvents } from '@/composables/useVoteEvents'
import { createDelayedRefetch } from '@/utils/delayedRefetch'
import { isReplayedVoteConnection, VOTE_REFETCH_SPREAD_MS } from '@/utils/voteEventBus'
import type { ContentChangedEvent } from '~~/shared/types/sseEvents'
import type { ApiListResponse, ApiResponse, PublicEventDto } from '~~/shared/types/api'

const { t } = useI18n()
const localePath = useLocalePath()

// Server-rendered banner. Once the tab's shared active vote has loaded it
// takes over, so the page sends no GET of its own when a vote opens or closes.
const { data: activeData } = await useFetch<ApiResponse<ActiveVoteData | null>>('/api/votes/active')
useLastGoodData(activeData)
const { activeVote: liveActiveVote, hasLoaded: activeVoteLoaded } = useActiveVote()
const activeVote = computed(() =>
  activeVoteLoaded.value ? liveActiveVote.value : (activeData.value?.data ?? null)
)
const activeVotePath = computed(() => {
  if (!activeVote.value?.event) return '/'
  return `/${activeVote.value.event.slug || activeVote.value.event.id}/${activeVote.value.slug || activeVote.value.id}`
})

const {
  data: eventsData,
  error: eventsError,
  status: eventsStatus,
  refresh: refreshEvents,
} = await useFetch<ApiListResponse<PublicEventDto>>('/api/events')
// SSE-triggered refreshes that fail keep the last list on screen.
useLastGoodData(eventsData)
const events = computed(() => eventsData.value?.data ?? [])
// Failed with nothing to show: an error with a retry, not "no events".
const eventsFailed = computed(() => !eventsData.value && Boolean(eventsError.value))

// The list shows only event fields, so only event-level changes reload it.
const { spreadDelay } = useVoteEvents({
  onEvent(type, payload) {
    if (type === 'connected') {
      // Every real connection, the first one included: an event created or
      // hidden between the SSR load and the subscription, or while the stream
      // was down, is otherwise missed. A replay means the stream was already
      // up when this page mounted, and its own load is newer.
      if (!isReplayedVoteConnection(payload)) eventsRefresh.request()
      return
    }
    if (type === 'content-changed') {
      const { scope } = payload as Partial<ContentChangedEvent>
      if (scope === 'events' || scope === 'event') eventsRefresh.request()
    }
  },
})
// Spread over the tab's share of the window, so a room does not reload at once.
const eventsRefresh = createDelayedRefetch(
  () => refreshEvents(),
  () => spreadDelay(VOTE_REFETCH_SPREAD_MS)
)
onBeforeUnmount(eventsRefresh.cancel)

useSeoMeta({
  title: t('app.title'),
  description: t('app.description'),
})
</script>

<template>
  <UContainer class="py-8 sm:py-12 lg:py-16">
    <!-- Live vote banner -->
    <NuxtLink
      v-if="activeVote"
      :to="localePath(activeVotePath)"
      class="mb-8 flex items-center gap-3 rounded-xl bg-linear-to-r from-red-600 to-red-700 px-5 py-4 text-white transition hover:opacity-90 dark:from-red-800 dark:to-red-900"
    >
      <span class="relative flex size-3">
        <span
          class="animate-pulse-live absolute inline-flex size-full rounded-full bg-white opacity-75"
        />
        <span class="relative inline-flex size-3 rounded-full bg-white" />
      </span>
      <span class="text-lg font-bold">{{ t('votes.activeNow') }}</span>
      <span class="text-white/80">-</span>
      <span class="font-medium">{{ activeVote.name }}</span>
      <UIcon name="i-tabler-arrow-right" class="ml-auto size-5" aria-hidden="true" />
    </NuxtLink>

    <!-- Local vote tool -->
    <NuxtLink
      :to="localePath('/local')"
      class="border-default bg-default hover:bg-muted/30 group mb-8 flex items-center gap-6 rounded-2xl border p-6 transition sm:p-8"
    >
      <div
        class="bg-primary/10 text-primary flex size-14 shrink-0 items-center justify-center rounded-xl"
      >
        <UIcon name="i-tabler-chart-bar" class="size-7" />
      </div>
      <div class="min-w-0 flex-1">
        <p class="text-lg font-semibold">{{ t('localVote.title') }}</p>
        <p class="text-muted mt-0.5 text-sm">{{ t('localVote.description') }}</p>
      </div>
      <UIcon
        name="i-tabler-arrow-right"
        class="text-muted size-5 shrink-0 transition-transform group-hover:translate-x-1"
      />
    </NuxtLink>

    <!-- Events grid -->
    <div class="animate-fade-slide-up mb-8">
      <h1 class="font-heading text-3xl font-bold tracking-tight sm:text-4xl">
        {{ t('events.title') }}
      </h1>
    </div>

    <ErrorState
      v-if="eventsFailed"
      :retrying="eventsStatus === 'pending'"
      @retry="refreshEvents()"
    />

    <div
      v-else-if="events.length > 0"
      class="stagger-list grid gap-6 sm:grid-cols-2 lg:grid-cols-3"
    >
      <EventCard
        v-for="ev in events"
        :id="ev.id"
        :key="ev.id"
        :slug="ev.slug"
        :name="ev.name"
        :banner="ev.banner"
        :start-date="ev.startDate"
        :end-date="ev.endDate"
      />
    </div>

    <div v-else class="animate-fade-in py-24 text-center">
      <UIcon name="i-tabler-calendar-off" class="text-muted mx-auto size-16" aria-hidden="true" />
      <p class="text-muted mt-4 text-lg">{{ t('events.noEvents') }}</p>
    </div>
  </UContainer>
</template>
