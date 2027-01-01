import { useLocalStorage } from '@vueuse/core'
import {
  createLocalVoteDefaultState,
  createLocalVoteStateSerializer,
  parseLocalVoteState,
  reassignLocalVoteShortcuts,
  type LocalVoteOption,
  type LocalVoteState,
} from '@/utils/localVoteState'
import {
  DEFAULT_OPTION_COLORS,
  countsByDefault,
  getVoteShortcut,
} from '~~/shared/constants/voteOptions'

function makeDefaultState(): LocalVoteState {
  const { t } = useI18n()

  return createLocalVoteDefaultState(t('localVote.title'))
}

function makeId() {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

function removeLastHistoryEntry(history: string[], optionId: string) {
  const index = history.lastIndexOf(optionId)

  if (index === -1) {
    return false
  }

  history.splice(index, 1)

  return true
}

export function useLocalVote() {
  const defaultState = makeDefaultState()
  // The serializer validates every stored value it reads, including the ones
  // other tabs write; invalid JSON or a corrupt state falls back to defaults.
  const state = useLocalStorage<LocalVoteState>(
    'recuento-local-vote',
    () => ({
      ...defaultState,
    }),
    { serializer: createLocalVoteStateSerializer(defaultState.name) }
  )
  state.value = parseLocalVoteState(state.value, defaultState.name)

  const totalVotes = computed(() => state.value.options.reduce((s, o) => s + o.count, 0))
  const canUndo = computed(() => state.value.history.length > 0)
  const canRedo = computed(() => state.value.redoHistory.length > 0)

  function addOption(label: string) {
    const idx = state.value.options.length
    state.value.redoHistory = []
    state.value.options.push({
      id: makeId(),
      label,
      color: DEFAULT_OPTION_COLORS[idx % DEFAULT_OPTION_COLORS.length] ?? null,
      count: 0,
      shortcut: getVoteShortcut(idx),
      canWin: countsByDefault(label),
    })
  }

  function removeOption(id: string) {
    state.value.options = state.value.options.filter((o) => o.id !== id)
    state.value.history = state.value.history.filter((optionId) => optionId !== id)
    state.value.redoHistory = state.value.redoHistory.filter((optionId) => optionId !== id)
    reassignLocalVoteShortcuts(state.value.options)
  }

  function incrementOption(id: string) {
    if (!state.value.open) return

    const opt = state.value.options.find((o) => o.id === id)
    if (!opt) return

    opt.count++
    state.value.history.push(id)
    state.value.redoHistory = []
  }

  function decrementOption(id: string) {
    if (!state.value.open) return

    const opt = state.value.options.find((o) => o.id === id)
    if (!opt || opt.count <= 0) return

    opt.count = Math.max(0, opt.count - 1)
    removeLastHistoryEntry(state.value.history, id)
    state.value.redoHistory = []
  }

  function setCount(id: string, count: number) {
    if (!state.value.open) return

    const opt = state.value.options.find((o) => o.id === id)
    if (!opt) return

    opt.count = Math.max(0, count)
    state.value.history = []
    state.value.redoHistory = []
  }

  function updateColor(id: string, color: string | null) {
    const opt = state.value.options.find((o) => o.id === id)
    if (opt) opt.color = color
  }

  function updateCanWin(id: string, canWin: boolean) {
    const opt = state.value.options.find((o) => o.id === id)
    if (opt) opt.canWin = canWin
  }

  function setMinimumVotes(value: number | null) {
    state.value.minimumVotes = value
  }

  function setMaxWinners(value: number | null) {
    state.value.maxWinners = value
  }

  function resetCounts() {
    state.value.options.forEach((o) => (o.count = 0))
    state.value.history = []
    state.value.redoHistory = []
  }

  function clearAll() {
    state.value = { ...defaultState, options: [], history: [], redoHistory: [] }
  }

  function reorderOptions(newOrder: LocalVoteOption[]) {
    state.value.options = newOrder
    state.value.history = []
    state.value.redoHistory = []
    reassignLocalVoteShortcuts(state.value.options)
  }

  function undoLastVote() {
    if (!state.value.open) {
      return null
    }

    while (state.value.history.length > 0) {
      const optionId = state.value.history.pop()

      if (!optionId) {
        break
      }

      const option = state.value.options.find((entry) => entry.id === optionId)

      if (!option || option.count <= 0) {
        continue
      }

      option.count--
      state.value.redoHistory.push(optionId)

      return optionId
    }

    return null
  }

  function redoLastVote() {
    if (!state.value.open) {
      return null
    }

    while (state.value.redoHistory.length > 0) {
      const optionId = state.value.redoHistory.pop()

      if (!optionId) {
        break
      }

      const option = state.value.options.find((entry) => entry.id === optionId)

      if (!option) {
        continue
      }

      option.count++
      state.value.history.push(optionId)

      return optionId
    }

    return null
  }

  return {
    state,
    totalVotes,
    canUndo,
    canRedo,
    addOption,
    removeOption,
    incrementOption,
    decrementOption,
    setCount,
    updateColor,
    updateCanWin,
    setMinimumVotes,
    setMaxWinners,
    resetCounts,
    clearAll,
    reorderOptions,
    undoLastVote,
    redoLastVote,
  }
}
