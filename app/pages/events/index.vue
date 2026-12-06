<script setup lang="ts">
import type { ApiListResponse, PublicEventDto } from '~~/shared/types/api'

const { t } = useI18n()

const { data, error, status, refresh } =
  await useFetch<ApiListResponse<PublicEventDto>>('/api/events')
const eventList = computed(() => data.value?.data ?? [])
// Failed with nothing to show: an error with a retry, not "no events".
const loadFailed = computed(() => !data.value && Boolean(error.value))

useSeoMeta({ title: () => t('events.title') })
</script>

<template>
  <div class="animate-fade-slide-up mx-auto max-w-7xl px-4 py-8 sm:px-6 sm:py-12 lg:px-8">
    <h1 class="font-heading mb-8 text-3xl font-bold tracking-tight">
      {{ t('events.title') }}
    </h1>

    <ErrorState v-if="loadFailed" :retrying="status === 'pending'" @retry="refresh()" />

    <div
      v-else-if="eventList.length > 0"
      class="stagger-list grid gap-6 sm:grid-cols-2 lg:grid-cols-3"
    >
      <EventCard
        v-for="ev in eventList"
        :id="ev.id"
        :key="ev.id"
        :slug="ev.slug"
        :name="ev.name"
        :banner="ev.banner"
        :start-date="ev.startDate"
        :end-date="ev.endDate"
      />
    </div>

    <div v-else class="py-24 text-center">
      <UIcon name="i-tabler-calendar-off" class="text-muted mx-auto size-12" aria-hidden="true" />
      <p class="text-muted mt-4 text-lg">{{ t('events.noEvents') }}</p>
    </div>
  </div>
</template>
