import { computed, onBeforeUnmount, watch } from 'vue'
import { getVoteShortcut } from '~~/shared/constants/voteOptions'
import type {
  AdminOptionCountDto,
  AdminPanelVote,
  AdminPanelVoteOption,
  ApiResponse,
} from '~~/shared/types/api'
import {
  type CountOutcome,
  type CountUndoGate,
  useCountHistory,
} from '@/composables/useCountHistory'
import { getApiErrorDetails } from '@/composables/useApiErrorMessage'
import { useOptimisticCounts } from '@/composables/useOptimisticCounts'
import { resolveCountChangeFollowUp } from '@/utils/countChangeOutcome'
import { createCountRequestQueue } from '@/utils/countRequestQueue'

type CountAction = 'increment' | 'decrement' | 'set-count'

// Without a timeout a request stuck on a half-open connection would freeze the
// option's burst (and hide every newer count) until the browser gives up.
const COUNT_REQUEST_TIMEOUT_MS = 10_000
// The server gives up on a request after its pool wait (30 s) plus its
// statement_timeout (30 s): by then a click without an answer is stored or not.
const COUNT_SETTLE_RECHECK_MS = 65_000

interface CountChangeOptions {
  body?: { count: number; expectedVersion?: number }
  gate?: CountUndoGate
}

export interface AdminVoteCountsDeps {
  vote: () => AdminPanelVote
  eventId: () => string
  /** The vote is being opened or closed: no new count change starts. */
  isPaused: () => boolean
  /** Reload the event (the panel's `refresh` event). */
  refresh: () => void
  /** Hand a confirmed count to the page (the panel's `update-option` event). */
  updateOption: (optionId: string, fields: Partial<AdminPanelVoteOption>) => void
}

/**
 * The counting side of the admin vote panel: +1, -1, set count, undo and redo,
 * with their requests and toasts.
 *
 * The server count is the truth; useOptimisticCounts shows each click at once
 * and keeps the newest confirmed count per option by version, so neither a late
 * response nor an older snapshot (refresh, SSE) can move a count back. SSE count
 * updates only exist for visible votes: on a hidden vote the responses are what
 * bring the panel in line with the database. The undo/redo history and its undo
 * gate live in useCountHistory.
 */
export function useAdminVoteCounts(deps: AdminVoteCountsDeps) {
  const { t } = useI18n()
  const toast = useToast()
  const { getApiErrorDescription } = useApiErrorMessage()

  const counts = useOptimisticCounts(() => deps.vote().options)
  const canCount = () => deps.vote().open && !deps.isPaused()
  const countHistory = useCountHistory({
    isOpen: canCount,
    getDisplayedCount: (optionId) => getDisplayedCount(optionId),
    sendCountChange: (optionId, action, gate) =>
      sendCountChange(optionId, action, action === 'increment' ? 1 : -1, gate ? { gate } : {}),
  })
  const { canUndo, canRedo, clearRedoHistory, clearHistory } = countHistory

  const displayOptions = computed<AdminPanelVoteOption[]>(() =>
    deps.vote().options.map((o, index) => ({
      ...o,
      shortcut: getVoteShortcut(index),
      count: counts.displayedCount(o),
      version: counts.currentVersion(o),
    }))
  )

  function getDisplayedCount(optionId: string) {
    return displayOptions.value.find((option) => option.id === optionId)?.count ?? null
  }

  // Once an option has nothing in flight, hand its newest confirmed count to the
  // page so everything reading the vote (closed list, winners) agrees.
  function syncConfirmedCount(optionId: string) {
    if (counts.hasPending(optionId)) return
    const option = deps.vote().options.find((entry) => entry.id === optionId)
    const newer = option ? counts.newerThan(option) : null
    if (newer) deps.updateOption(optionId, { count: newer.count, version: newer.version })
  }

  let settleRecheckTimer: ReturnType<typeof setTimeout> | null = null

  function scheduleSettleRecheck() {
    if (settleRecheckTimer) clearTimeout(settleRecheckTimer)
    settleRecheckTimer = setTimeout(() => {
      settleRecheckTimer = null
      deps.refresh()
    }, COUNT_SETTLE_RECHECK_MS)
  }

  onBeforeUnmount(() => {
    if (settleRecheckTimer) clearTimeout(settleRecheckTimer)
  })

  const requests = createCountRequestQueue()

  // Applies `delta` at once and sends the request; resolveCountChangeFollowUp
  // says what each outcome means. With `gate` (an undo), the request waits for
  // that earlier click and is not sent ('skipped', rolled back silently) unless
  // the click was stored and the gate's epoch still matches
  // (countHistory.passUndoGate).
  function sendCountChange(
    optionId: string,
    action: CountAction,
    delta: number,
    options: CountChangeOptions = {}
  ): Promise<CountOutcome> {
    return requests.add(optionId, action === 'set-count', (setCountBefore) =>
      runCountChange(optionId, action, delta, options, setCountBefore)
    )
  }

  async function runCountChange(
    optionId: string,
    action: CountAction,
    delta: number,
    options: CountChangeOptions,
    setCountBefore: Promise<unknown> | undefined
  ): Promise<CountOutcome> {
    const result = await counts.change(optionId, delta, async () => {
      // Only an undo, or a click right after a set count, waits: every other
      // request is sent without yielding.
      if (setCountBefore) await setCountBefore
      if (options.gate) await countHistory.passUndoGate(optionId, options.gate)
      const res = await $fetch<ApiResponse<AdminOptionCountDto>>(
        `/api/admin/events/${deps.eventId()}/votes/${deps.vote().id}/options/${optionId}/${action}`,
        action === 'set-count'
          ? { method: 'POST', body: options.body, timeout: COUNT_REQUEST_TIMEOUT_MS }
          : { method: 'POST', timeout: COUNT_REQUEST_TIMEOUT_MS }
      )
      return res?.data
    })

    const followUp = resolveCountChangeFollowUp(result)
    if (followUp.outcome === 'ok') syncConfirmedCount(optionId)
    if (followUp.refresh) deps.refresh()
    // A late commit must show up even on a hidden vote (no SSE count updates).
    if (followUp.recheck) scheduleSettleRecheck()
    if (followUp.toast === 'uncertain') {
      toast.add({
        title: t('admin.toasts.countUncertain'),
        description: t('admin.toasts.countUncertainDescription'),
        color: 'warning',
      })
    } else if (followUp.toast === 'error' && result.status !== 'ok') {
      const isConflict = getApiErrorDetails(result.error).messageKey === 'optionCountChanged'
      toast.add({
        title: isConflict ? t('admin.toasts.countConflict') : t('common.error'),
        description: getApiErrorDescription(result.error),
        color: isConflict ? 'warning' : 'error',
      })
    }
    return followUp.outcome
  }

  // Drop history for options removed elsewhere.
  watch(
    () =>
      deps
        .vote()
        .options.map((o) => o.id)
        .join(','),
    () => {
      countHistory.retainOptions(new Set(deps.vote().options.map((o) => o.id)))
    }
  )

  // A closed vote takes no more counts: forget what was in flight and the history.
  watch(
    () => deps.vote().open,
    (open) => {
      if (!open) {
        countHistory.bumpRound()
        counts.reset()
        clearHistory()
      }
    }
  )

  async function incrementOption(optionId: string) {
    // Records the click in the history; a failed one has left it by now.
    const outcome = await countHistory.increment(optionId)
    if (outcome === 'failed' || outcome === 'unknown') {
      umTrackEvent('vote_increment_failed', { voteId: deps.vote().id, optionId })
    }
  }

  async function decrementOption(optionId: string) {
    if (!canCount()) return
    const current = getDisplayedCount(optionId)
    if (current === null || current <= 0) return
    clearRedoHistory()
    await sendCountChange(optionId, 'decrement', -1)
  }

  /** `expectedVersion`: the option version shown when the operator started editing. */
  async function setOptionCount(optionId: string, count: number, expectedVersion?: number) {
    if (!canCount()) return
    const current = getDisplayedCount(optionId)
    if (current === null || current === count) return
    // Clears the history; a waiting undo on this option must not land after the
    // count set here.
    countHistory.beginSetCount(optionId)
    toast.add({ title: t('admin.toasts.historyCleared'), color: 'neutral', duration: 2000 })
    await sendCountChange(optionId, 'set-count', count - current, {
      body: { count, expectedVersion },
    })
  }

  /** Before an open or close: an undo still waiting for its click must not land after it. */
  function beginOpenToggle() {
    countHistory.bumpRound()
  }

  /** After an open or close: the counts and history of the old round are gone. */
  function resetRound() {
    counts.reset()
    clearHistory()
  }

  return {
    displayOptions,
    getDisplayedCount,
    hasPendingCount: counts.hasPending,
    settleCounts: requests.settle,
    canUndo,
    canRedo,
    clearHistory,
    incrementOption,
    decrementOption,
    setOptionCount,
    undo: () => countHistory.undo(),
    redo: () => countHistory.redo(),
    beginOpenToggle,
    resetRound,
  }
}
