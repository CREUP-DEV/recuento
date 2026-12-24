<script setup lang="ts">
import type { AdminPanelVote } from '~~/shared/types/api'

// Header of a vote card: name (expands or collapses the card), open/close, the
// total and the secondary actions. Every action is an event; the panel sends
// the requests.
const props = defineProps<{
  vote: AdminPanelVote
  expanded: boolean
  phase: 'setup' | 'voting' | 'results'
  totalVotes: number
  togglingOpen: boolean
  canUndo: boolean
  canRedo: boolean
  canCopy: boolean
}>()

const emit = defineEmits<{
  toggle: []
  'toggle-open': []
  'show-settings': []
  undo: []
  redo: []
  copy: []
  'toggle-visibility': []
  delete: []
}>()

const { t } = useI18n()

const openActionLabel = computed(() =>
  props.phase === 'results' ? t('admin.reopenVote') : t('admin.openVote')
)
</script>

<template>
  <div
    class="border-default relative z-10 flex flex-col gap-3 border-b px-4 py-3 transition-colors duration-200 sm:px-5"
    :class="vote.open ? 'bg-muted/20' : 'bg-transparent'"
  >
    <!-- Row 1: name + primary action -->
    <div class="flex min-w-0 items-start gap-3">
      <button
        type="button"
        class="focus-visible:ring-primary/60 flex min-w-0 flex-1 items-start gap-2 rounded-sm pt-1 text-left focus-visible:ring-2 focus-visible:outline-none"
        :aria-expanded="expanded"
        :aria-controls="`admin-vote-panel-${vote.id}`"
        @click="emit('toggle')"
      >
        <UIcon
          name="i-tabler-chevron-right"
          class="text-muted size-4 shrink-0 transition-transform duration-200"
          :class="expanded ? 'rotate-90' : ''"
          aria-hidden="true"
        />
        <span class="min-w-0 leading-snug font-semibold wrap-break-word">{{ vote.name }}</span>
      </button>
      <UButton
        v-if="!vote.open"
        icon="i-tabler-player-play"
        variant="subtle"
        color="success"
        size="sm"
        class="shrink-0 transition-transform duration-200 active:scale-95"
        :loading="togglingOpen"
        :aria-label="openActionLabel"
        @click="emit('toggle-open')"
      >
        {{ openActionLabel }}
      </UButton>
      <UButton
        v-else
        icon="i-tabler-player-stop"
        variant="subtle"
        color="error"
        size="sm"
        class="shrink-0 transition-transform duration-200 active:scale-95"
        :loading="togglingOpen"
        :aria-label="t('admin.closeVote')"
        @click="emit('toggle-open')"
      >
        {{ t('admin.closeVote') }}
      </UButton>
    </div>
    <!-- Row 2: status + secondary actions -->
    <div class="flex flex-wrap items-center gap-2 pl-6">
      <span v-if="phase !== 'setup'" class="text-muted text-sm">
        {{ t('admin.totalEmitted') }}:
        <span class="font-mono font-semibold">{{ totalVotes }}</span>
      </span>
      <div class="ml-auto flex flex-wrap items-center justify-end gap-1">
        <UButton
          v-if="phase !== 'setup'"
          icon="i-tabler-settings"
          variant="ghost"
          color="neutral"
          size="sm"
          :aria-label="t('admin.viewVoteSettings')"
          @click="emit('show-settings')"
        />
        <Transition name="vote-controls">
          <div v-if="vote.open" class="hidden md:inline-flex">
            <UButton
              icon="i-tabler-arrow-back-up"
              variant="subtle"
              color="neutral"
              size="xs"
              :disabled="!canUndo"
              :aria-keyshortcuts="expanded ? 'Backspace' : undefined"
              @click="emit('undo')"
            >
              {{ t('admin.undoLastVoteButton') }}
            </UButton>
          </div>
        </Transition>
        <Transition name="vote-controls">
          <div v-if="vote.open" class="hidden md:inline-flex">
            <UButton
              icon="i-tabler-arrow-forward-up"
              variant="subtle"
              color="neutral"
              size="xs"
              :disabled="!canRedo"
              :aria-keyshortcuts="expanded ? 'Shift+Backspace' : undefined"
              @click="emit('redo')"
            >
              {{ t('admin.redoLastVoteButton') }}
            </UButton>
          </div>
        </Transition>
        <UButton
          icon="i-tabler-copy"
          variant="subtle"
          color="neutral"
          size="xs"
          :disabled="!canCopy"
          @click="emit('copy')"
        >
          <span class="hidden sm:inline">{{ t('admin.copyResults') }}</span>
        </UButton>
        <UButton
          :color="vote.visible ? 'success' : 'neutral'"
          variant="subtle"
          size="xs"
          :aria-pressed="vote.visible"
          :disabled="vote.open && vote.visible"
          @click="emit('toggle-visibility')"
        >
          {{ vote.visible ? t('admin.visible') : t('admin.hidden') }}
        </UButton>
        <UButton
          icon="i-tabler-trash"
          variant="ghost"
          color="error"
          size="sm"
          :aria-label="t('admin.deleteVote')"
          @click="emit('delete')"
        />
      </div>
    </div>
  </div>
</template>
