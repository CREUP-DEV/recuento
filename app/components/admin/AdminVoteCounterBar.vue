<script setup lang="ts">
import { getMobileOptionButtonStyle, getOptionDisplayColor } from '~~/shared/utils/votePresentation'
import type { AdminPanelVoteOption } from '~~/shared/types/api'
import { getOptionButtonText } from '@/utils/initials'

// The mobile counter: one big button per option plus undo and redo, fixed to
// the bottom of the screen. `height` reports its size so the panel can leave
// room for it.
const props = defineProps<{
  show: boolean
  options: AdminPanelVoteOption[]
  canUndo: boolean
  canRedo: boolean
}>()

const emit = defineEmits<{
  increment: [optionId: string]
  undo: []
  redo: []
}>()

const height = defineModel<number>('height', { default: 0 })

const { t } = useI18n()

const barRef = ref<HTMLElement | null>(null)
const { height: barHeight } = useElementSize(barRef)
watch(
  barHeight,
  (value) => {
    height.value = value
  },
  { immediate: true }
)
</script>

<template>
  <Teleport to="body">
    <Transition name="vote-float">
      <div v-if="props.show" class="md:hidden">
        <div
          ref="barRef"
          class="border-default bg-default/95 fixed inset-x-4 bottom-4 z-40 rounded-2xl border p-3 shadow-lg backdrop-blur"
        >
          <div class="flex flex-wrap justify-center gap-2">
            <button
              v-for="(option, index) in options"
              :key="option.id"
              type="button"
              class="focus-visible:outline-primary flex size-14 items-center justify-center rounded-xl text-base font-bold shadow-sm transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-95"
              :style="getMobileOptionButtonStyle(getOptionDisplayColor(option.color, index))"
              :aria-label="t('admin.incrementOption', { option: option.label })"
              :aria-keyshortcuts="option.shortcut ?? undefined"
              :title="option.label"
              @click="emit('increment', option.id)"
            >
              <span aria-hidden="true">{{ getOptionButtonText(option) }}</span>
            </button>

            <div class="flex gap-2">
              <button
                type="button"
                class="bg-inverted text-inverted focus-visible:outline-primary flex size-14 items-center justify-center rounded-xl shadow-sm transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                :disabled="!canUndo"
                :aria-label="t('admin.undoLastVoteButton')"
                :title="t('admin.undoLastVoteButton')"
                @click="emit('undo')"
              >
                <UIcon name="i-tabler-arrow-back-up" class="size-5" aria-hidden="true" />
              </button>

              <button
                type="button"
                class="bg-inverted text-inverted focus-visible:outline-primary flex size-14 items-center justify-center rounded-xl shadow-sm transition-transform duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-95 disabled:cursor-not-allowed disabled:opacity-50"
                :disabled="!canRedo"
                :aria-label="t('admin.redoLastVoteButton')"
                :title="t('admin.redoLastVoteButton')"
                @click="emit('redo')"
              >
                <UIcon name="i-tabler-arrow-forward-up" class="size-5" aria-hidden="true" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
