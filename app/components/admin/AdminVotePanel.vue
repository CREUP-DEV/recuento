<script setup lang="ts">
import draggable from 'vuedraggable'
import { getVoteShortcut } from '~~/shared/constants/voteOptions'
import { buildVoteResultsText } from '~~/shared/utils/votePresentation'
import { calculateWinners } from '~~/shared/utils/winnerCalculation'
import { useAdminVoteCounts } from '@/composables/useAdminVoteCounts'
import {
  collectDefaultColorOverrides,
  moveVoteOption,
  withReassignedVoteShortcuts,
} from '@/utils/optionOrder'
import type {
  AdminPanelVote,
  AdminPanelVoteOption,
  AdminVoteClosedDto,
  AdminVoteDto,
  AdminVoteOpenedDto,
  ApiResponse,
} from '~~/shared/types/api'

type VoteOption = AdminPanelVoteOption
type Vote = AdminPanelVote

const props = defineProps<{
  vote: Vote
  eventId: string
  expanded: boolean
}>()

const emit = defineEmits<{
  refresh: [focusVoteId?: string]
  toggle: []
  'update-vote': [fields: Partial<Vote>]
  'update-option': [optionId: string, fields: Partial<VoteOption>]
}>()

const { t } = useI18n()
const toast = useToast()
const { getApiErrorDescription } = useApiErrorMessage()
const localePath = useLocalePath()
const { copy } = useClipboard()
const { launchConfetti } = useConfetti()

// ─── Counting ─────────────────────────────────────────────────────────────────
// +1, -1, set count, undo and redo, with their requests and toasts
// (useAdminVoteCounts over useOptimisticCounts and useCountHistory).

const isTogglingOpen = ref(false)

const {
  displayOptions,
  getDisplayedCount,
  hasPendingCount,
  settleCounts,
  canUndo,
  canRedo,
  clearHistory,
  incrementOption,
  decrementOption,
  setOptionCount,
  undo: undoLastVote,
  redo: redoLastVote,
  beginOpenToggle,
  resetRound,
} = useAdminVoteCounts({
  vote: () => props.vote,
  eventId: () => props.eventId,
  isPaused: () => isTogglingOpen.value,
  refresh: () => emit('refresh'),
  updateOption: (optionId, fields) => emit('update-option', optionId, fields),
})

const { flashingOptionId, flashOption } = useVoteKeyboard(
  computed(() => displayOptions.value),
  (optionId) => incrementOption(optionId),
  // A collapsed card shows no counters: a key pressed then must not count.
  computed(() => props.vote.open && props.expanded && !isTogglingOpen.value),
  () => undoLastVote(),
  () => redoLastVote()
)

// A tap on a button does not blur an input on iOS: finish a count edit first,
// so the typed number is sent before what the button does.
function commitCountEdit() {
  if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
}

function incrementAndFlash(optionId: string) {
  commitCountEdit()
  if (isTogglingOpen.value) return
  void incrementOption(optionId)
  flashOption(optionId)
}

function decrementAndFlash(optionId: string) {
  commitCountEdit()
  if (isTogglingOpen.value) return
  const option = displayOptions.value.find((entry) => entry.id === optionId)
  if (!option || option.count <= 0) return
  void decrementOption(optionId)
  flashOption(optionId)
}

function triggerUndo() {
  const optionId = undoLastVote()
  if (optionId) flashOption(optionId)
}

function triggerRedo() {
  const optionId = redoLastVote()
  if (optionId) flashOption(optionId)
}

// ─── Results ──────────────────────────────────────────────────────────────────

const outcome = computed(() => {
  if (props.vote.open) return { winnerIds: new Set<string>(), tiedIds: new Set<string>() }
  return calculateWinners(
    displayOptions.value.map((o) => ({ id: o.id, count: o.count, canWin: o.canWin })),
    props.vote.minimumVotes,
    props.vote.maxWinners
  )
})
const winnerIds = computed(() => outcome.value.winnerIds)
const tiedOptions = computed(() =>
  displayOptions.value.filter((o) => outcome.value.tiedIds.has(o.id))
)

function getThresholdReached(option: VoteOption) {
  return (
    props.vote.minimumVotes !== null &&
    option.canWin &&
    (getDisplayedCount(option.id) ?? option.count) >= props.vote.minimumVotes
  )
}
const totalVotes = computed(() =>
  displayOptions.value.reduce((sum, option) => sum + option.count, 0)
)
type AdminVotePhase = 'setup' | 'voting' | 'results'
const votePhase = computed((): AdminVotePhase => {
  if (props.vote.open) return 'voting'
  if (totalVotes.value > 0) return 'results'
  return 'setup'
})

async function copyResults() {
  try {
    await copy(
      buildVoteResultsText(
        props.vote.name,
        t('admin.totalEmitted'),
        totalVotes.value,
        displayOptions.value
      )
    )
    toast.add({ title: t('admin.copySuccess'), color: 'success' })
  } catch {
    toast.add({ title: t('admin.copyError'), color: 'error' })
  }
}

// ─── Vote actions ─────────────────────────────────────────────────────────────

const showDeleteVoteModal = ref(false)
const showSettingsModal = ref(false)

async function toggleOpen() {
  if (isTogglingOpen.value) return
  const action = props.vote.open ? 'close' : 'open'
  commitCountEdit()
  isTogglingOpen.value = true
  try {
    if (action === 'close') {
      // The result must hold every count the operator sees: wait for the
      // changes in flight (new ones are paused) and stay open if one failed.
      const stored = await settleCounts()
      // Another admin closed it meanwhile.
      if (!props.vote.open) return
      if (!stored) {
        toast.add({
          title: t('admin.toasts.closeBlockedByCount'),
          description: t('admin.toasts.closeBlockedByCountDescription'),
          color: 'warning',
        })
        return
      }
    }
    // An undo still waiting for its click must not land after the open/close.
    beginOpenToggle()
    const res = await $fetch<ApiResponse<AdminVoteOpenedDto | AdminVoteClosedDto>>(
      `/api/admin/events/${props.eventId}/votes/${props.vote.id}/${action}`,
      { method: 'POST' }
    )
    toast.add({
      title: props.vote.open ? t('admin.toasts.voteClosed') : t('admin.toasts.voteOpened'),
      color: 'success',
    })
    umTrackEvent(action === 'open' ? 'vote_opened' : 'vote_closed', { voteId: props.vote.id })
    if (
      action === 'close' &&
      props.vote.confettiEnabled &&
      'winnerIds' in res.data &&
      res.data.winnerIds.length &&
      !res.data.tiedIds.length
    ) {
      launchConfetti()
    }
    resetRound()
    emit('refresh', action === 'open' ? props.vote.id : undefined)
  } catch (err: unknown) {
    // The conflict details sit in the h3 error's `data` (openVote in
    // server/utils/voteLifecycle.ts), one level inside the body. A conflict
    // found by the unique index carries no details and takes the generic toast.
    const { data: errorData } = getApiErrorDetails(err)
    const openEventId =
      typeof errorData.openEventId === 'string' ? errorData.openEventId : undefined
    const openVoteName =
      typeof errorData.openVoteName === 'string' ? errorData.openVoteName : undefined
    if (openEventId) {
      toast.add({
        title: t('admin.toasts.openVoteBlocked'),
        description: t('admin.toasts.openVoteConflict', { name: openVoteName }),
        color: 'warning',
        actions: [
          {
            label: t('admin.toasts.goToVote'),
            onClick: async () => {
              await navigateTo(localePath(`/admin/events/${openEventId}`))
            },
          },
        ],
      })
      umTrackEvent('vote_open_conflict', { voteId: props.vote.id })
    } else {
      toast.add({
        title: t('common.error'),
        description: getApiErrorDescription(err),
        color: 'error',
      })
      // Another admin may have opened, closed or deleted the vote meanwhile.
      emit('refresh')
    }
  } finally {
    isTogglingOpen.value = false
  }
}

async function toggleVisibility() {
  const newVisible = !props.vote.visible
  emit('update-vote', { visible: newVisible })
  try {
    await $fetch(`/api/admin/events/${props.eventId}/votes/${props.vote.id}`, {
      method: 'PATCH',
      body: { visible: newVisible },
    })
  } catch (error) {
    emit('update-vote', { visible: !newVisible })
    toast.add({
      title: t('admin.toasts.voteVisibilityError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  }
}

async function deleteVote() {
  showDeleteVoteModal.value = false
  try {
    await $fetch(`/api/admin/events/${props.eventId}/votes/${props.vote.id}`, { method: 'DELETE' })
    toast.add({ title: t('admin.toasts.voteDeleted'), color: 'success' })
    emit('refresh')
  } catch (error) {
    toast.add({
      title: t('admin.toasts.voteDeleteError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  }
}

// ─── Vote settings ────────────────────────────────────────────────────────────
// The requests and the accordion state stay here: AdminVoteSetupSettings is
// unmounted as soon as the vote opens, so a save that finishes after that
// must still update the page, and a vote closed with no votes goes back to
// setup with the accordion collapsed.

const settingsOpen = ref(true)

async function saveVoteSettings(
  fields: Partial<Pick<Vote, 'slug' | 'minimumVotes' | 'maxWinners' | 'confettiEnabled'>>,
  successToast: boolean
) {
  try {
    const response = await $fetch<ApiResponse<AdminVoteDto>>(
      `/api/admin/events/${props.eventId}/votes/${props.vote.id}`,
      { method: 'PATCH', body: fields }
    )
    // The server may adjust a slug: the page takes the stored one.
    emit('update-vote', 'slug' in fields ? { slug: response.data.slug } : fields)
    if (successToast) toast.add({ title: t('admin.toasts.voteSettingsUpdated'), color: 'success' })
    return response.data
  } catch (error) {
    toast.add({
      title: t('admin.toasts.voteSettingsError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
    return null
  }
}

watch(
  () => props.vote.open,
  (open) => {
    if (open) settingsOpen.value = false
  }
)

// ─── Option editing (closed vote) ─────────────────────────────────────────────

const pendingDeleteOptionId = ref<string | null>(null)
const pendingDeleteOptionLabel = computed(
  () => displayOptions.value.find((o) => o.id === pendingDeleteOptionId.value)?.label ?? ''
)

// vuedraggable reorders this list in place, so it stays a local copy of the
// options while a reorder is being stored.
const sortableOptions = ref<VoteOption[]>([])
const isReorderingOptions = ref(false)
const dragStartOptions = ref<VoteOption[]>([])
const { listContainerRef: closedOptionsContainerRef, animateLayoutChange } = useListFlipAnimation()

watch(
  () => props.vote.options,
  (options) => {
    if (isReorderingOptions.value) {
      return
    }

    sortableOptions.value = withReassignedVoteShortcuts(options)
  },
  { immediate: true }
)

async function updateOptionColor(optionId: string, color: string | null) {
  try {
    await $fetch(`/api/admin/events/${props.eventId}/votes/${props.vote.id}/options/${optionId}`, {
      method: 'PATCH',
      body: { color },
    })
    sortableOptions.value = sortableOptions.value.map((option) =>
      option.id === optionId ? { ...option, color } : option
    )
    emit('update-option', optionId, { color })
  } catch (error) {
    toast.add({
      title: t('admin.toasts.colorError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  }
}

async function updateOptionCanWin(optionId: string, canWin: boolean) {
  try {
    await $fetch(`/api/admin/events/${props.eventId}/votes/${props.vote.id}/options/${optionId}`, {
      method: 'PATCH',
      body: { canWin },
    })
    emit('update-option', optionId, { canWin })
    const opt = sortableOptions.value.find((o) => o.id === optionId)
    if (opt) opt.canWin = canWin
  } catch (error) {
    toast.add({
      title: t('admin.toasts.canWinError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  }
}

async function executeDeleteOption() {
  if (!pendingDeleteOptionId.value) return
  try {
    await $fetch(
      `/api/admin/events/${props.eventId}/votes/${props.vote.id}/options/${pendingDeleteOptionId.value}`,
      { method: 'DELETE' }
    )
    clearHistory()
    emit('refresh')
  } catch (error) {
    toast.add({
      title: t('admin.toasts.optionDeleteError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
  } finally {
    pendingDeleteOptionId.value = null
  }
}

async function addOption(label: string) {
  const trimmedLabel = label.trim()

  if (!trimmedLabel) return false

  try {
    await $fetch(`/api/admin/events/${props.eventId}/votes/${props.vote.id}/options`, {
      method: 'POST',
      body: { label: trimmedLabel },
    })
    clearHistory()
    emit('refresh')
    return true
  } catch (error) {
    toast.add({
      title: t('admin.toasts.optionAddError'),
      description: getApiErrorDescription(error),
      color: 'error',
    })
    return false
  }
}

async function persistOptionOrder(orderedIds: string[], colorOverrides?: Record<string, string>) {
  try {
    await $fetch(`/api/admin/events/${props.eventId}/votes/${props.vote.id}/options/reorder`, {
      method: 'POST',
      body: {
        orderedIds,
        ...(colorOverrides && Object.keys(colorOverrides).length > 0 ? { colorOverrides } : {}),
      },
    })
    clearHistory()
    emit('update-vote', {
      options: sortableOptions.value.map((option) => ({ ...option })),
    })
    return true
  } catch {
    return false
  }
}

async function moveOption(fromIndex: number, toIndex: number) {
  if (isReorderingOptions.value) return
  const previousOptions = sortableOptions.value.map((option) => ({ ...option }))
  const move = moveVoteOption(sortableOptions.value, fromIndex, toIndex)
  if (!move) return

  await animateLayoutChange(() => {
    sortableOptions.value = move.options
  })

  isReorderingOptions.value = true

  const persisted = await persistOptionOrder(
    move.options.map((option) => option.id),
    move.colorOverrides
  )

  if (!persisted) {
    await animateLayoutChange(() => {
      sortableOptions.value = previousOptions
    })
    toast.add({ title: t('admin.toasts.reorderError'), color: 'error' })
  }

  isReorderingOptions.value = false
}

function onDragStart() {
  dragStartOptions.value = sortableOptions.value.map((option) => ({ ...option }))
}

async function onDragChange(event: { moved?: { oldIndex: number; newIndex: number } }) {
  if (!event.moved) {
    return
  }

  const previousOptions = dragStartOptions.value.map((option) => ({ ...option }))
  const colorOverrides = collectDefaultColorOverrides(sortableOptions.value)

  isReorderingOptions.value = true
  sortableOptions.value.forEach((option, i) => {
    if (colorOverrides[option.id]) option.color = colorOverrides[option.id]!
    option.shortcut = getVoteShortcut(i)
  })

  const persisted = await persistOptionOrder(
    sortableOptions.value.map((option) => option.id),
    colorOverrides
  )

  if (!persisted) {
    sortableOptions.value = previousOptions
    toast.add({ title: t('admin.toasts.reorderError'), color: 'error' })
  }

  isReorderingOptions.value = false
}

// ─── Layout ───────────────────────────────────────────────────────────────────

const activeShortcuts = computed(() =>
  displayOptions.value
    .map((option) => option.shortcut)
    .filter((shortcut): shortcut is string => Boolean(shortcut))
)

const showCounterBar = computed(() => props.vote.open && displayOptions.value.length > 0)
const counterBarHeight = ref(0)
const isDesktop = useMediaQuery('(min-width: 768px)')
const mobileBottomPadding = computed(() =>
  !isDesktop.value && showCounterBar.value ? `${counterBarHeight.value + 16}px` : undefined
)

// Warn before unloading while a vote is active so admins don't accidentally lose context
useEventListener(window, 'beforeunload', (e: BeforeUnloadEvent) => {
  if (props.vote.open) {
    e.preventDefault()
  }
})
</script>

<template>
  <div
    :id="`admin-vote-card-${vote.id}`"
    class="border-default bg-default relative overflow-hidden rounded-xl border transition-[background-color,border-color,box-shadow,padding] duration-200 md:pb-0"
    :class="vote.open ? 'border-primary/20 shadow-sm' : 'shadow-sm'"
    :style="mobileBottomPadding ? { paddingBottom: mobileBottomPadding } : {}"
  >
    <AdminVoteHeader
      :vote="vote"
      :expanded="expanded"
      :phase="votePhase"
      :total-votes="totalVotes"
      :toggling-open="isTogglingOpen"
      :can-undo="canUndo"
      :can-redo="canRedo"
      :can-copy="displayOptions.length > 0 && votePhase !== 'setup'"
      @toggle="emit('toggle')"
      @toggle-open="toggleOpen"
      @show-settings="showSettingsModal = true"
      @undo="triggerUndo"
      @redo="triggerRedo"
      @copy="copyResults"
      @toggle-visibility="toggleVisibility"
      @delete="showDeleteVoteModal = true"
    />

    <!-- Options -->
    <div v-show="expanded" :id="`admin-vote-panel-${vote.id}`" class="relative z-10 space-y-4 p-6">
      <AdminVoteSetupSettings
        v-if="votePhase === 'setup'"
        v-model:open="settingsOpen"
        :vote="vote"
        :save="saveVoteSettings"
      />

      <!-- Results with winners (post-close) -->
      <div
        v-if="votePhase === 'results' && displayOptions.length > 0 && winnerIds.size > 0"
        class="border-default rounded-lg border p-4"
      >
        <p class="text-muted mb-2 text-xs font-semibold tracking-wide uppercase">
          {{ t('votes.winners') }}
        </p>
        <div class="flex flex-wrap gap-2">
          <span
            v-for="option in displayOptions.filter((o) => winnerIds.has(o.id))"
            :key="option.id"
            class="bg-warning/5 text-warning ring-warning/25 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-medium ring-1 ring-inset"
          >
            <UIcon name="i-tabler-trophy" class="size-3.5" />
            {{ option.label }}
          </span>
        </div>
      </div>

      <VoteTie v-if="votePhase === 'results'" :options="tiedOptions" />

      <div v-if="vote.open" class="space-y-3">
        <VoteOptionRow
          v-for="(option, index) in displayOptions"
          :key="option.id"
          :option="option"
          :flashing="flashingOptionId === option.id"
          :index="index"
          :total="totalVotes"
          :is-first="index === 0"
          :is-last="index === displayOptions.length - 1"
          :locked="true"
          :active="vote.open"
          :count-edit-disabled="isTogglingOpen || hasPendingCount(option.id)"
          :threshold-reached="getThresholdReached(option)"
          @increment="incrementAndFlash(option.id)"
          @decrement="decrementAndFlash(option.id)"
          @delete="pendingDeleteOptionId = option.id"
          @set-count="(count, expectedVersion) => setOptionCount(option.id, count, expectedVersion)"
          @update-color="(color) => updateOptionColor(option.id, color)"
        />
      </div>

      <div v-else ref="closedOptionsContainerRef" class="space-y-3">
        <p class="text-muted flex items-start gap-2 text-sm">
          <UIcon name="i-tabler-toggle-right" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span>
            {{
              votePhase === 'results' ? t('admin.resultsSwitchHelp') : t('admin.optionSwitchHelp')
            }}
          </span>
        </p>
        <draggable
          :list="sortableOptions"
          item-key="id"
          tag="div"
          class="space-y-3"
          handle=".drag-handle"
          :disabled="isReorderingOptions || votePhase === 'results'"
          drag-class="vote-dragging"
          ghost-class="vote-drag-ghost"
          animation="180"
          @start="onDragStart"
          @change="onDragChange"
        >
          <template #item="{ element: option, index }">
            <VoteOptionRow
              :option="option"
              :flashing="flashingOptionId === option.id"
              :index="index"
              :total="totalVotes"
              :is-first="index === 0"
              :is-last="index === sortableOptions.length - 1"
              :locked="isReorderingOptions"
              :active="vote.open"
              :is-winner="winnerIds.has(option.id)"
              :results-mode="votePhase === 'results'"
              :hide-count="votePhase === 'setup'"
              :hide-progress="votePhase === 'setup'"
              :hide-can-win-label="votePhase === 'setup'"
              @delete="pendingDeleteOptionId = option.id"
              @update-color="(color) => updateOptionColor(option.id, color)"
              @update-can-win="(canWin) => updateOptionCanWin(option.id, canWin)"
              @move-up="moveOption(index, index - 1)"
              @move-down="moveOption(index, index + 1)"
            />
          </template>
        </draggable>
      </div>

      <AdminVoteShortcutHints
        v-if="vote.open && activeShortcuts.length > 0"
        :shortcuts="activeShortcuts"
      />

      <AdminVoteCounterBar
        v-model:height="counterBarHeight"
        :show="showCounterBar"
        :options="displayOptions"
        :can-undo="canUndo"
        :can-redo="canRedo"
        @increment="incrementAndFlash"
        @undo="triggerUndo"
        @redo="triggerRedo"
      />

      <AdminVoteAddOption
        v-if="votePhase === 'setup'"
        :option-count="vote.options.length"
        :disabled="vote.open"
        :add="addOption"
      />
    </div>
  </div>

  <AdminConfirmDeleteModal
    v-model:open="showDeleteVoteModal"
    :title="t('admin.deleteVote')"
    :message="t('admin.deleteVoteConfirmMessage', { name: vote.name })"
    @confirm="deleteVote"
  />

  <AdminConfirmDeleteModal
    :open="pendingDeleteOptionId !== null"
    :title="t('admin.deleteOption')"
    :message="t('admin.deleteOptionMessage', { name: pendingDeleteOptionLabel })"
    @update:open="pendingDeleteOptionId = null"
    @confirm="executeDeleteOption"
  />

  <AdminVoteSettingsModal v-model:open="showSettingsModal" :vote="vote" />
</template>
