<script setup lang="ts">
import { calculateWinners } from '~~/shared/utils/winnerCalculation'
import type { ContentChangedEvent, VoteStatusChangeEvent } from '~~/shared/types/sseEvents'
import { useVoteEvents } from '@/composables/useVoteEvents'
import { createDelayedRefetch } from '@/utils/delayedRefetch'
import { isReplayedVoteConnection, VOTE_REFETCH_SPREAD_MS } from '@/utils/voteEventBus'

const { t } = useI18n()
const localePath = useLocalePath()
const { formatDateRange } = useLocaleFormatting()
const route = useRoute()
const eventParam = route.params.eventId as string

const { data, error, status, refresh } = await useFetch(`/api/events/${eventParam}`)
// An SSE-triggered refresh that fails keeps the event on screen.
useLastGoodData(data)
const ev = computed(() => data.value?.data)
const eventId = computed(() => ev.value?.id ?? eventParam)
const eventSlug = computed(() => ev.value?.slug ?? eventParam)
const eventVotes = computed(() => ev.value?.votes ?? [])
const openVoteId = computed(() => eventVotes.value.find((vote) => vote.open)?.id ?? null)

function getVotePath(vote: { id: string; slug?: string | null }) {
  return `/${eventSlug.value || eventId.value}/${vote.slug || vote.id}`
}

function scrollToVote(voteId: string) {
  document.getElementById(`vote-${voteId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

function getVoteOutcome(vote: {
  open: boolean
  minimumVotes?: number | null
  maxWinners?: number | null
  options?: Array<{ id: string; count: number; canWin?: boolean }>
}) {
  if (vote.open || !vote.options?.length) return { winnerIds: [], tiedIds: [] }
  const { winnerIds, tiedIds } = calculateWinners(
    vote.options.map((o) => ({ id: o.id, count: o.count, canWin: o.canWin ?? true })),
    vote.minimumVotes ?? null,
    vote.maxWinners ?? null
  )
  return { winnerIds: [...winnerIds], tiedIds: [...tiedIds] }
}

const voteOutcomes = computed(
  () => new Map(eventVotes.value.map((vote) => [vote.id, getVoteOutcome(vote)]))
)

function getVoteWinnerIds(voteId: string): string[] {
  return voteOutcomes.value.get(voteId)?.winnerIds ?? []
}

function getVoteTiedIds(voteId: string): string[] {
  return voteOutcomes.value.get(voteId)?.tiedIds ?? []
}

// Only a missing event is a 404 (error.vue on SSR, the app.vue boundary on
// client navigation); any other failure shows an error with a retry.
if (!ev.value && isNotFoundFetchError(error.value)) {
  throw createError({ status: 404, data: { messageKey: 'errors.eventNotFound' } })
}

useSeoMeta({
  title: () => ev.value?.name ?? t('events.title'),
})

// A vote opened in this event: scrolled to once the reload shows it.
let pendingScrollVoteId: string | null = null

const { spreadDelay } = useVoteEvents({
  onEvent(type, payload) {
    if (type === 'connected') {
      // Every real connection, the first one included: a vote opened or
      // closed between the SSR load and the subscription, or while the stream
      // was down, is otherwise missed. A replay means the stream was already
      // up when this page mounted, and its own load is newer.
      if (!isReplayedVoteConnection(payload)) eventRefresh.request()
      return
    }

    if (type === 'vote-status-change') {
      const data = payload as Partial<VoteStatusChangeEvent>
      if (data.eventId && data.eventId !== eventId.value) return
      if (data.open && data.voteId) pendingScrollVoteId = data.voteId
      else if (data.voteId === pendingScrollVoteId) pendingScrollVoteId = null
      eventRefresh.request()
      return
    }

    if (type === 'content-changed') {
      const data = payload as Partial<ContentChangedEvent>
      if (!data.eventId || data.eventId === eventId.value) eventRefresh.request()
    }
  },
})

// Spread over the tab's share of the window, so a room does not reload at once.
const eventRefresh = createDelayedRefetch(
  async () => {
    // Taken when the request is sent: a vote opened while it is in flight
    // waits for the next reload, which is the one that shows it.
    const scrollVoteId = pendingScrollVoteId
    pendingScrollVoteId = null
    await refresh()
    if (scrollVoteId) setTimeout(() => scrollToVote(scrollVoteId), 50)
  },
  () => spreadDelay(VOTE_REFETCH_SPREAD_MS)
)
onBeforeUnmount(eventRefresh.cancel)

onMounted(async () => {
  await nextTick()
  if (openVoteId.value) setTimeout(() => scrollToVote(openVoteId.value as string), 50)
})
</script>

<template>
  <div v-if="ev" class="animate-fade-slide-up">
    <!-- Banner hero -->
    <div v-if="ev.banner" class="bg-muted relative aspect-7/2 w-full overflow-hidden">
      <!-- Decorative: the event name is the heading below. A plain img, since
           NuxtImg adds an inline onerror during SSR that the CSP blocks. -->
      <img
        :src="ev.banner"
        alt=""
        class="size-full object-cover"
        width="1400"
        height="400"
        loading="eager"
        decoding="async"
      />
      <div class="absolute inset-0 bg-linear-to-t from-black/60 to-transparent" />
      <div class="absolute inset-x-0 bottom-0 p-6 sm:p-8 lg:p-12">
        <h1
          class="font-heading text-3xl font-bold text-white drop-shadow-lg sm:text-4xl lg:text-5xl"
        >
          {{ ev.name }}
        </h1>
        <p class="mt-2 text-white/90">
          {{ formatDateRange(ev.startDate, ev.endDate) }}
        </p>
      </div>
    </div>

    <!-- No banner fallback -->
    <div v-else class="mx-auto max-w-7xl px-4 pt-8 sm:px-6 lg:px-8">
      <h1 class="font-heading text-3xl font-bold tracking-tight sm:text-4xl">
        {{ ev.name }}
      </h1>
      <p class="text-muted mt-2">{{ formatDateRange(ev.startDate, ev.endDate) }}</p>
    </div>

    <!-- Votes -->
    <div class="mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
      <h2 class="font-heading mb-6 text-2xl font-bold">{{ t('votes.title') }}</h2>

      <nav
        v-if="eventVotes.length > 0"
        class="border-default bg-default mb-6 rounded-xl border p-3 shadow-sm sm:p-4"
        :aria-label="t('votes.jumpToVote')"
      >
        <p class="text-muted mb-3 text-sm font-medium">{{ t('votes.jumpToVote') }}</p>
        <div class="flex gap-2 overflow-x-auto pb-1 sm:flex-wrap sm:overflow-visible sm:pb-0">
          <a
            v-for="vote in eventVotes"
            :key="vote.id"
            :href="`#vote-${vote.id}`"
            class="border-default hover:border-primary/40 hover:bg-muted/40 focus-visible:ring-primary/60 inline-flex max-w-64 shrink-0 items-center gap-2 rounded-lg border px-3 py-2 text-sm font-medium transition focus-visible:ring-2 focus-visible:outline-none"
          >
            <span
              v-if="vote.open"
              class="bg-success size-2 shrink-0 rounded-full"
              aria-hidden="true"
            />
            <span class="truncate">{{ vote.name }}</span>
          </a>
        </div>
      </nav>

      <div v-if="eventVotes.length > 0" class="stagger-list space-y-6">
        <div
          v-for="vote in eventVotes"
          :id="`vote-${vote.id}`"
          :key="vote.id"
          class="border-default bg-default scroll-mt-24 overflow-hidden rounded-xl border shadow-sm"
        >
          <div class="border-default flex items-center justify-between gap-4 border-b px-6 py-4">
            <div class="flex items-center gap-3">
              <NuxtLink
                :to="localePath(getVotePath(vote))"
                class="font-heading hover:text-creup-red-600 dark:hover:text-creup-red-400 text-lg font-semibold transition-colors"
              >
                {{ vote.name }}
              </NuxtLink>
            </div>
            <VoteStatus :open="vote.open" :started-at="vote.startedAt" :ended-at="vote.endedAt" />
          </div>

          <div class="p-6">
            <template v-if="vote.open">
              <NuxtLink
                :to="localePath(getVotePath(vote))"
                class="flex items-center justify-center gap-3 rounded-xl bg-linear-to-r from-red-600 to-red-700 px-6 py-5 text-white transition hover:opacity-90 dark:from-red-800 dark:to-red-900"
              >
                <span class="relative flex size-3">
                  <span
                    class="animate-pulse-live absolute inline-flex size-full rounded-full bg-white opacity-75"
                  />
                  <span class="relative inline-flex size-3 rounded-full bg-white" />
                </span>
                <span class="text-lg font-bold">{{ t('votes.activeNow') }}</span>
                <span class="text-white/80">-</span>
                <span class="font-medium">{{ t('votes.viewVote') }}</span>
                <UIcon name="i-tabler-arrow-right" class="ml-auto size-5" />
              </NuxtLink>
            </template>
            <template v-else>
              <template v-if="vote.options && vote.options.length > 0">
                <div v-if="getVoteWinnerIds(vote.id).length > 0" class="mb-4 flex flex-wrap gap-2">
                  <span
                    v-for="opt in vote.options.filter((o) =>
                      getVoteWinnerIds(vote.id).includes(o.id)
                    )"
                    :key="opt.id"
                    class="bg-warning/5 text-warning ring-warning/25 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold ring-1 ring-inset"
                  >
                    <UIcon name="i-tabler-trophy" class="size-3.5" />
                    {{ opt.label }}
                  </span>
                </div>
                <VoteTie
                  :options="vote.options.filter((o) => getVoteTiedIds(vote.id).includes(o.id))"
                  class="mb-4"
                />
                <VoteChart :options="vote.options" :winner-ids="getVoteWinnerIds(vote.id)" />
              </template>
              <p v-else class="text-muted text-sm">{{ t('votes.noVotes') }}</p>
            </template>
          </div>
        </div>
      </div>

      <div v-else class="py-16 text-center">
        <UIcon name="i-tabler-checkbox" class="text-muted mx-auto size-12" />
        <p class="text-muted mt-4 text-lg">{{ t('votes.noVotes') }}</p>
      </div>
    </div>
  </div>

  <UContainer v-else class="py-16">
    <ErrorState :retrying="status === 'pending'" @retry="refresh()" />
  </UContainer>
</template>
