<script setup lang="ts">
const { t } = useI18n()

const props = defineProps<{
  open: boolean
  startedAt?: string | null
  endedAt?: string | null
  size?: 'md' | 'lg' | 'xl'
}>()

const status = computed(() => {
  if (props.open) return 'open'
  return 'closed'
})
</script>

<template>
  <UBadge
    :color="status === 'open' ? 'success' : 'neutral'"
    :variant="status === 'open' ? 'solid' : 'subtle'"
    :size="props.size ?? 'md'"
    class="inline-flex items-center gap-1.5"
  >
    <!-- bg-current follows the badge text, so the dot keeps its contrast in both modes. -->
    <span v-if="status === 'open'" class="relative flex size-2" aria-hidden="true">
      <span
        class="animate-pulse-live absolute inline-flex size-full rounded-full bg-current opacity-75"
      />
      <span class="relative inline-flex size-2 rounded-full bg-current" />
    </span>
    {{ t(`votes.${status}`) }}
  </UBadge>
</template>
