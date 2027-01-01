<script setup lang="ts">
// Options level on votes for the last place of a closed vote. Shown instead of
// (or next to) the winners: no trophy and no confetti for a tie.
const props = defineProps<{
  options: Array<{ id: string; label: string }>
  /** 'sm' = admin panel and lists, 'md' = the page of the vote (default: 'sm') */
  size?: 'sm' | 'md'
}>()

const { t } = useI18n()
const isMd = computed(() => props.size === 'md')
</script>

<template>
  <div
    v-if="options.length > 0"
    class="border-default bg-default border"
    :class="isMd ? 'rounded-2xl p-6 shadow-sm' : 'rounded-xl p-4'"
  >
    <p
      class="text-highlighted mb-1 font-semibold tracking-wide uppercase"
      :class="isMd ? 'text-base' : 'text-xs'"
    >
      {{ t('votes.tie') }}
    </p>
    <p class="text-muted mb-3" :class="isMd ? 'text-base' : 'text-sm'">{{ t('votes.tieHelp') }}</p>
    <div class="flex flex-wrap gap-2">
      <span
        v-for="option in options"
        :key="option.id"
        class="bg-muted text-highlighted ring-default inline-flex items-center rounded-full font-semibold ring-1 ring-inset"
        :class="isMd ? 'gap-2 px-5 py-2 text-base' : 'gap-1.5 px-3 py-1 text-sm'"
      >
        <UIcon
          name="i-tabler-equal"
          class="shrink-0"
          :class="isMd ? 'size-5' : 'size-3.5'"
          aria-hidden="true"
        />
        {{ option.label }}
      </span>
    </div>
  </div>
</template>
