<script setup lang="ts">
import { getDefaultOptionColor } from '~~/shared/utils/votePresentation'
import { useCountEdit } from '@/composables/useCountEdit'
import { isDefaultOptionColorAt } from '@/utils/optionColorDefaults'

const { t } = useI18n()

interface VoteOption {
  id: string
  label: string
  color: string | null
  count: number
  /** Sent back with a set count; /local has none. */
  version?: number
  shortcut: string | null
  canWin: boolean
}

const props = defineProps<{
  option: VoteOption
  index: number
  total: number
  isFirst: boolean
  isLast: boolean
  locked?: boolean
  active?: boolean
  /** The count cannot be edited now (a change of it is still being sent). */
  countEditDisabled?: boolean
  flashing?: boolean
  thresholdReached?: boolean
  isWinner?: boolean
  resultsMode?: boolean
  hideCount?: boolean
  hideProgress?: boolean
  hideCanWinLabel?: boolean
  /** 'sm' = admin panel, 'md' = local vote (default: 'sm') */
  size?: 'sm' | 'md'
}>()

const emit = defineEmits<{
  increment: []
  decrement: []
  delete: []
  setCount: [count: number, expectedVersion?: number]
  updateColor: [color: string | null]
  'update-can-win': [canWin: boolean]
  moveUp: []
  moveDown: []
}>()

// The count input is 16 px wherever iOS may zoom on focus. The 'sm' size
// (admin desktop) drops to 14 px from the sm breakpoint up, where the number
// spinner would leave a three-digit count no room in w-11.
const isMd = computed(() => props.size === 'md')

const defaultColor = computed(() => getDefaultOptionColor(props.index))

const colorInput = ref<HTMLInputElement | null>(null)
const countInputElement = ref<HTMLInputElement | null>(null)

function openColorPicker() {
  if (colorInput.value?.showPicker) {
    colorInput.value.showPicker()
  } else {
    colorInput.value?.click()
  }
}

function onColorChange(e: Event) {
  emit('updateColor', (e.target as HTMLInputElement).value)
}

const { countInput, isEditingCount, startEditingCount, confirmCount, cancelCountEdit } =
  useCountEdit({
    option: () => props.option,
    canEdit: () => Boolean(props.active) && !props.countEditDisabled,
    submit: (count, expectedVersion) => emit('setCount', count, expectedVersion),
  })

const canShowReorderControls = computed(
  () => !props.locked && !(props.isFirst && props.isLast) && !props.resultsMode
)
const canShowVoteControls = computed(() => Boolean(props.active) && !props.resultsMode)
const canShowDelete = computed(() => !props.active && !props.resultsMode)
const canShowColorControls = computed(() => !props.active && !props.resultsMode)
// Also with results: an option that should not have counted is corrected here.
const canShowCanWin = computed(() => !props.active)
const canShowCount = computed(() => !props.hideCount)

watch(isEditingCount, async (editing) => {
  if (!editing) return
  await nextTick()
  countInputElement.value?.focus()
  countInputElement.value?.select()
})
</script>

<template>
  <div
    :data-option-id="option.id"
    class="group space-y-1.5 border border-transparent transition-[padding,border-radius,box-shadow,background-color,border-color] duration-220 ease-out"
    :class="[
      active
        ? 'bg-default rounded-xl p-3 shadow-sm'
        : 'bg-default hover:bg-muted/20 rounded-2xl p-4 shadow-sm',
      flashing ? 'bg-primary/8 ring-primary/20 ring-1' : '',
      thresholdReached && !flashing ? 'bg-green-50 dark:bg-green-950/20' : '',
    ]"
  >
    <div class="flex flex-wrap items-center gap-x-2 gap-y-2 md:flex-nowrap">
      <!-- Reorder controls -->
      <div v-if="canShowReorderControls" class="flex shrink-0 items-center gap-1.5">
        <div class="hidden min-h-18 flex-col justify-center gap-1 sm:flex">
          <UButton
            v-if="!isFirst"
            icon="i-tabler-chevron-up"
            variant="ghost"
            color="neutral"
            size="sm"
            :aria-label="t('admin.moveOptionUp')"
            :ui="{ base: 'p-1.5' }"
            @click="emit('moveUp')"
          />
          <UButton
            v-if="!isLast"
            icon="i-tabler-chevron-down"
            variant="ghost"
            color="neutral"
            size="sm"
            :aria-label="t('admin.moveOptionDown')"
            :ui="{ base: 'p-1.5' }"
            @click="emit('moveDown')"
          />
        </div>

        <span
          class="drag-handle text-muted flex cursor-grab touch-none items-center rounded p-1.5 active:cursor-grabbing"
          :title="t('admin.reorderOption')"
        >
          <UIcon name="i-tabler-grip-vertical" class="size-4" aria-hidden="true" />
          <span class="sr-only">{{ t('admin.reorderOption') }}</span>
        </span>
      </div>

      <!-- Color swatch / picker -->
      <div class="flex shrink-0 items-center gap-2 self-center">
        <button
          v-if="canShowColorControls"
          type="button"
          class="relative inline-flex size-4 shrink-0 cursor-pointer items-center justify-center self-center rounded-full ring-1 ring-transparent transition focus-within:ring-2 hover:ring-2 hover:ring-offset-1"
          :style="{ '--tw-ring-color': option.color ?? defaultColor }"
          :aria-label="t('admin.changeColor')"
          :title="t('admin.changeColor')"
          @click.stop="openColorPicker"
        >
          <span
            class="block size-4 rounded-full ring-1 ring-black/5"
            :style="{ backgroundColor: option.color ?? defaultColor }"
            aria-hidden="true"
          />
        </button>
        <input
          v-if="canShowColorControls"
          ref="colorInput"
          type="color"
          class="sr-only"
          tabindex="-1"
          :aria-label="t('admin.selectedColor', { color: option.color ?? defaultColor })"
          :value="option.color ?? defaultColor"
          @change.stop="onColorChange"
        />
        <output v-if="canShowColorControls" class="sr-only" aria-live="polite">
          {{ t('admin.selectedColor', { color: option.color ?? defaultColor }) }}
        </output>
        <span
          v-if="!canShowColorControls"
          class="block size-4 shrink-0 self-center rounded-full ring-1 ring-black/5"
          :style="{ backgroundColor: option.color ?? defaultColor }"
          aria-hidden="true"
        />

        <span
          v-if="option.shortcut"
          class="text-muted shrink-0 font-mono text-xs font-semibold md:hidden"
        >
          {{ `${option.shortcut}.` }}
        </span>
      </div>

      <!-- Reset color button -->
      <UButton
        v-if="canShowColorControls && !isDefaultOptionColorAt(option.color, index)"
        icon="i-tabler-refresh"
        variant="ghost"
        color="neutral"
        size="xs"
        :aria-label="t('admin.resetOptionColor')"
        :title="t('admin.resetOptionColor')"
        @click.stop="emit('updateColor', null)"
      />

      <!-- Label + winner / canWin -->
      <div class="flex min-w-0 flex-1 items-center gap-2">
        <span
          class="min-w-0 text-left leading-snug font-medium wrap-break-word whitespace-normal"
          :class="[isMd ? 'text-base' : 'text-sm']"
        >
          {{ option.label }}
        </span>
        <UIcon
          v-if="isWinner"
          name="i-tabler-trophy"
          class="text-warning shrink-0"
          :class="isMd ? 'size-5' : 'size-4'"
          :aria-label="t('accessibility.winner')"
        />
        <span v-else-if="active && !option.canWin" class="text-muted shrink-0 text-xs">
          {{ t('admin.cannotWin') }}
        </span>
        <div
          v-if="canShowCanWin"
          class="ml-auto flex min-h-9 shrink-0 items-center gap-1.5 self-center"
        >
          <USwitch
            :model-value="option.canWin"
            size="xs"
            :disabled="locked"
            :aria-label="t('admin.toggleCanWin')"
            @update:model-value="(val: boolean) => emit('update-can-win', val)"
          />
          <span v-if="!hideCanWinLabel" class="text-muted hidden text-xs select-none sm:inline">
            {{ option.canWin ? t('admin.canWin') : t('admin.cannotWin') }}
          </span>
        </div>
      </div>

      <!-- Vote controls (increment/decrement/count) -->
      <Transition name="vote-controls" mode="out-in">
        <div
          v-if="canShowVoteControls"
          key="vote-controls"
          class="flex items-center gap-1"
          :class="isMd ? '' : 'w-full justify-between md:w-auto md:justify-start'"
        >
          <UButton
            icon="i-tabler-minus"
            variant="ghost"
            color="neutral"
            size="sm"
            :disabled="option.count <= 0"
            :aria-label="t('admin.decrementVote')"
            :ui="{ base: 'transition-transform duration-150 active:scale-90' }"
            @click="emit('decrement')"
          />
          <button
            v-if="!isEditingCount"
            type="button"
            class="inline-flex h-9 items-center justify-center rounded-md bg-transparent font-mono font-bold tabular-nums transition-colors hover:bg-black/5"
            :class="isMd ? 'w-12 text-base' : 'w-11 text-sm'"
            :aria-label="t('admin.editCount')"
            :title="t('admin.editCount')"
            :disabled="countEditDisabled"
            @click="startEditingCount"
          >
            {{ option.count }}
          </button>
          <input
            v-else
            ref="countInputElement"
            v-model="countInput"
            class="border-default bg-default text-default focus:border-primary/40 focus:ring-primary/10 h-9 rounded-md border text-center font-mono font-bold tabular-nums outline-none focus:ring-2"
            :class="isMd ? 'w-12 text-base' : 'w-11 text-base sm:text-sm'"
            type="number"
            min="0"
            inputmode="numeric"
            @blur="confirmCount"
            @keydown.enter.prevent="confirmCount"
            @keydown.escape.prevent="cancelCountEdit"
          />
          <UButton
            icon="i-tabler-plus"
            variant="solid"
            color="primary"
            size="sm"
            :aria-label="t('admin.incrementOption', { option: option.label })"
            :aria-keyshortcuts="option.shortcut ?? undefined"
            :ui="{ base: 'transition-transform duration-150 active:scale-90' }"
            @click="emit('increment')"
          />
        </div>
        <div
          v-else-if="canShowCount"
          key="count-display"
          class="bg-muted/70 rounded-full px-3 py-1 text-center font-mono font-bold tabular-nums"
          :class="isMd ? 'min-w-14 text-base' : 'min-w-12 text-sm'"
        >
          {{ option.count }}
        </div>
      </Transition>

      <!-- Delete button -->
      <Transition name="vote-controls">
        <div v-if="canShowDelete" class="flex min-h-9 items-center self-center">
          <UButton
            icon="i-tabler-trash"
            variant="ghost"
            color="error"
            size="sm"
            :disabled="locked"
            :aria-label="t('admin.deleteOption')"
            :ui="{ base: 'transition-transform duration-150 active:scale-90' }"
            @click="emit('delete')"
          />
        </div>
      </Transition>
    </div>

    <VoteBar
      v-if="!hideProgress"
      :count="option.count"
      :total="total"
      :color="option.color ?? defaultColor"
      :threshold-reached="thresholdReached"
      :is-winner="isWinner"
      :tall="isMd"
    />
  </div>
</template>
