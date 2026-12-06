<script setup lang="ts">
// Shown when data could not be loaded, instead of an empty state, zeros or a
// 404 that would hide the failure. `retry` lets the user try again.
const props = withDefaults(
  defineProps<{
    title?: string
    description?: string
    retrying?: boolean
  }>(),
  { title: undefined, description: undefined, retrying: false }
)

const emit = defineEmits<{ retry: [] }>()
const { t } = useI18n()
</script>

<template>
  <div
    role="alert"
    class="border-error/30 bg-error/5 flex flex-col items-center gap-3 rounded-lg border px-6 py-10 text-center"
  >
    <UIcon name="i-tabler-alert-triangle" class="text-error size-8" aria-hidden="true" />
    <p class="text-highlighted font-semibold">{{ props.title ?? t('errorState.title') }}</p>
    <p class="text-muted max-w-prose text-sm">
      {{ props.description ?? t('errorState.description') }}
    </p>
    <UButton
      color="neutral"
      variant="outline"
      icon="i-tabler-refresh"
      :loading="props.retrying"
      @click="emit('retry')"
    >
      {{ t('common.retry') }}
    </UButton>
  </div>
</template>
