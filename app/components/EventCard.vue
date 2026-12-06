<script setup lang="ts">
const { formatDateRange } = useLocaleFormatting()
const localePath = useLocalePath()

const props = defineProps<{
  id: string
  slug?: string
  name: string
  banner: string | null
  startDate: string
  endDate: string
}>()
</script>

<template>
  <NuxtLink
    :to="localePath(`/${props.slug || props.id}`)"
    class="motion-card group border-default bg-default block overflow-hidden rounded-xl border shadow-sm"
  >
    <div class="bg-muted relative aspect-7/2 w-full overflow-hidden">
      <!-- Decorative: the card's heading names the event. A plain img, since
           NuxtImg adds an inline onerror during SSR that the CSP blocks. -->
      <img
        v-if="props.banner"
        :src="props.banner"
        alt=""
        class="size-full object-cover transition-transform duration-500 group-hover:scale-105"
        width="700"
        height="200"
        loading="lazy"
        decoding="async"
      />
      <div
        v-else
        class="from-creup-red-100 to-creup-blue-100 dark:from-creup-red-950 dark:to-creup-blue-950 flex size-full items-center justify-center bg-linear-to-br"
      >
        <UIcon
          name="i-tabler-calendar-event"
          class="text-creup-red-400 dark:text-creup-red-600 size-12"
          aria-hidden="true"
        />
      </div>
    </div>

    <div class="p-4">
      <h2
        class="font-heading group-hover:text-creup-red-600 dark:group-hover:text-creup-red-400 text-lg leading-tight font-semibold transition-colors"
      >
        {{ props.name }}
      </h2>
      <p class="text-muted mt-1 text-sm">
        {{ formatDateRange(props.startDate, props.endDate) }}
      </p>
    </div>
  </NuxtLink>
</template>
