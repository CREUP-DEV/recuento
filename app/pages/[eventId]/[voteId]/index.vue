<script setup lang="ts">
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
  eventPath,
  projectorPath,
  announcement,
  connectionState,
  reconnect,
} = await useLiveVotePage(eventParam, voteParam)

useSeoMeta({
  title: () => voteName.value,
  robots: 'noindex',
})
</script>

<template>
  <div class="animate-fade-slide-up mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8 lg:py-16">
    <!-- Opened, closed, winners: announced once, not on every count change. -->
    <p class="sr-only" role="status">{{ announcement }}</p>

    <template v-if="vote">
      <div v-if="event" class="mb-4">
        <NuxtLink
          :to="localePath(eventPath)"
          class="text-muted hover:text-highlighted inline-flex items-center gap-1 text-sm transition-colors"
        >
          <UIcon name="i-tabler-arrow-left" class="size-4" aria-hidden="true" />
          {{ event.name }}
        </NuxtLink>
      </div>

      <div class="mb-8 flex flex-wrap items-start justify-between gap-4">
        <div class="min-w-0">
          <h1 class="font-heading text-3xl font-bold tracking-tight sm:text-4xl">
            {{ voteName }}
          </h1>
          <div class="mt-3 flex flex-wrap items-center gap-3">
            <VoteStatus :open="isOpen" />
            <LiveConnectionStatus :state="connectionState" @retry="reconnect" />
          </div>
        </div>

        <div class="flex flex-col items-end gap-3">
          <div class="text-right">
            <p class="text-muted text-base">{{ t('votes.total') }}</p>
            <p class="font-mono text-4xl font-bold tabular-nums">{{ formatNumber(totalVotes) }}</p>
          </div>
          <UButton
            :to="localePath(projectorPath)"
            icon="i-tabler-presentation"
            color="neutral"
            variant="outline"
            size="sm"
          >
            {{ t('projector.open') }}
          </UButton>
        </div>
      </div>

      <div
        v-if="!isOpen && winnerOptions.length > 0"
        class="border-default bg-default mb-6 overflow-hidden rounded-2xl border p-6 shadow-sm"
      >
        <p class="text-muted mb-3 text-base font-semibold tracking-wide uppercase">
          {{ t('votes.winners') }}
        </p>
        <div class="flex flex-wrap gap-2">
          <span
            v-for="option in winnerOptions"
            :key="option.id"
            class="bg-warning/5 text-warning ring-warning/25 inline-flex items-center gap-2 rounded-full px-5 py-2 text-base font-semibold ring-1 ring-inset"
          >
            <UIcon name="i-tabler-trophy" class="size-5" aria-hidden="true" />
            {{ option.label }}
          </span>
        </div>
      </div>

      <VoteTie :options="tiedOptions" size="md" class="mb-6" />

      <div
        class="border-default bg-default overflow-hidden rounded-2xl border p-6 shadow-sm sm:p-8"
      >
        <VoteChart
          v-if="displayOptions.length > 0"
          :options="displayOptions"
          :winner-ids="winnerIds"
          :minimum-votes="minimumVotes"
          :is-open="isOpen"
        />
        <div v-else class="py-12 text-center">
          <UIcon
            name="i-tabler-chart-bar-off"
            class="text-muted mx-auto size-12"
            aria-hidden="true"
          />
          <p class="text-muted mt-4">{{ t('votes.noVotes') }}</p>
        </div>
      </div>
    </template>

    <ErrorState v-else :retrying="status === 'pending'" @retry="retry()" />
  </div>
</template>
