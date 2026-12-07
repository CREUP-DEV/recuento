<script setup lang="ts">
// Keyboard help under an open vote (desktop only).
defineProps<{
  shortcuts: string[]
}>()

const { t } = useI18n()
</script>

<template>
  <div class="text-muted hidden flex-wrap items-center gap-x-4 gap-y-1 text-xs md:flex">
    <span class="flex items-center gap-1.5">
      <UIcon name="i-tabler-keyboard" class="size-3.5" />
      {{ t('admin.keyboardShortcutsActive') }}
      <span v-for="s in shortcuts" :key="s">
        <kbd class="bg-muted rounded px-1 py-0.5 font-mono">{{ s }}</kbd>
      </span>
    </span>
    <span class="flex items-center gap-1.5">
      <kbd class="bg-muted rounded px-1.5 py-0.5 font-mono">⌫</kbd>
      {{ t('admin.undoLastVote') }}
    </span>
    <span class="flex items-center gap-1.5">
      <kbd class="bg-muted rounded px-1 py-0.5 font-mono">⇧</kbd>
      <kbd class="bg-muted rounded px-1.5 py-0.5 font-mono">⌫</kbd>
      {{ t('admin.redoLastVote') }}
    </span>
  </div>
</template>
