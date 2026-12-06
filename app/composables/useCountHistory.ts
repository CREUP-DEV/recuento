import { computed, markRaw, ref, type Ref } from 'vue'

// 'skipped': the request was never sent because the click it compensates for
// was not stored, or a later set-count or open/close made it obsolete (see
// passUndoGate). 'unknown': no HTTP response (timeout, dropped connection), so
// the server may still have stored it.
export type CountOutcome = 'ok' | 'failed' | 'unknown' | 'stale' | 'skipped'

// One stored (or in-flight) click. History entries are compared by identity,
// never by option id, and `settled` lets an undo wait for its click.
export interface CountHistoryEntry {
  optionId: string
  settled: Promise<CountOutcome>
}

// What an undo waits for before its decrement is sent: the click it undoes
// (`after`) and the undo epoch of its option when the undo was pressed.
export interface CountUndoGate {
  after: Promise<CountOutcome>
  epoch: string
}

// Thrown by passUndoGate when the undo must not be sent. The request callback
// lets it propagate, and the caller maps it to 'skipped' (or 'stale').
export const COUNT_CHANGE_SKIPPED = Symbol('count-change-skipped')

export interface CountHistoryDeps {
  /** Whether the vote is open (only an open vote takes counts). */
  isOpen: () => boolean
  /** The count the panel shows for an option, or null if it does not exist. */
  getDisplayedCount: (optionId: string) => number | null
  /**
   * Applies the change at once and sends it. With `gate` (an undo), the
   * request callback must call passUndoGate before sending.
   */
  sendCountChange: (
    optionId: string,
    action: 'increment' | 'decrement',
    gate?: CountUndoGate
  ) => Promise<CountOutcome>
}

/**
 * Undo/redo history of the admin vote counter.
 *
 * Only the state machine lives here: requests, toasts and the optimistic
 * counts stay with the caller, which injects them through `deps`.
 */
export function useCountHistory(deps: CountHistoryDeps) {
  const voteHistory = ref<CountHistoryEntry[]>([])
  const redoHistory = ref<CountHistoryEntry[]>([])
  // Bumped whenever a new action invalidates the redo stack, so a redo that
  // fails later does not bring its entry back.
  let redoEpoch = 0

  function clearRedoHistory() {
    redoEpoch++
    redoHistory.value = []
  }

  function clearHistory() {
    voteHistory.value = []
    clearRedoHistory()
  }

  // An undo waits for its click before it is sent. By then a set-count on the
  // same option or an open/close of the vote may have happened, and a decrement
  // landing after it would change the count the operator set or the closed
  // result: the undo is dropped instead.
  let roundEpoch = 0
  const setCountEpochs = new Map<string, number>()

  function undoEpoch(optionId: string) {
    return `${roundEpoch}:${setCountEpochs.get(optionId) ?? 0}`
  }

  function historyEntry(optionId: string, settled: Promise<CountOutcome>): CountHistoryEntry {
    return markRaw({ optionId, settled })
  }

  function removeHistoryEntry(list: Ref<CountHistoryEntry[]>, entry: CountHistoryEntry) {
    const index = list.value.indexOf(entry)
    if (index !== -1) list.value.splice(index, 1)
    return index
  }

  /**
   * Waits for the click an undo compensates for and throws COUNT_CHANGE_SKIPPED
   * unless that click was stored and `gate.epoch` still matches the option's
   * undo epoch (no set-count on it and no open/close since the undo).
   */
  async function passUndoGate(optionId: string, gate: CountUndoGate) {
    if ((await gate.after) !== 'ok') throw COUNT_CHANGE_SKIPPED
    if (gate.epoch !== undoEpoch(optionId)) throw COUNT_CHANGE_SKIPPED
  }

  /** The vote is being opened or closed: waiting undos must not land after it. */
  function bumpRound() {
    roundEpoch++
  }

  /**
   * A set-count on `optionId` is about to be sent: it clears the history, and a
   * waiting undo on this option must not land after the count set here.
   */
  function beginSetCount(optionId: string) {
    clearHistory()
    setCountEpochs.set(optionId, (setCountEpochs.get(optionId) ?? 0) + 1)
  }

  /** Drops history for options that no longer exist. */
  function retainOptions(validIds: ReadonlySet<string>) {
    voteHistory.value = voteHistory.value.filter((entry) => validIds.has(entry.optionId))
    redoHistory.value = redoHistory.value.filter((entry) => validIds.has(entry.optionId))
  }

  /**
   * Sends a +1 and records it in the history. Resolves to its outcome, or to
   * null when nothing was sent (vote closed, unknown option).
   */
  async function increment(optionId: string): Promise<CountOutcome | null> {
    if (!deps.isOpen()) {
      return null
    }

    if (deps.getDisplayedCount(optionId) === null) return null

    const entry = historyEntry(optionId, deps.sendCountChange(optionId, 'increment'))
    voteHistory.value.push(entry)
    clearRedoHistory()

    const outcome = await entry.settled
    if (outcome === 'failed' || outcome === 'unknown') {
      // Wherever the entry is now: an undo may have moved it to the redo stack.
      if (removeHistoryEntry(voteHistory, entry) === -1) removeHistoryEntry(redoHistory, entry)
    }
    return outcome
  }

  /** Undoes the last click. Returns its option id, or null if nothing was sent. */
  function undo() {
    if (!deps.isOpen()) {
      return null
    }

    const entry = voteHistory.value.at(-1)

    if (!entry) {
      return null
    }

    voteHistory.value.pop()
    const current = deps.getDisplayedCount(entry.optionId)

    if (current === null || current <= 0) {
      return null
    }

    redoHistory.value.push(entry)
    // Only undo a click that was really stored: the decrement waits for it.
    void deps
      .sendCountChange(entry.optionId, 'decrement', {
        after: entry.settled,
        epoch: undoEpoch(entry.optionId),
      })
      .then((outcome) => {
        // Not sent, or maybe stored: never offer it again either way.
        if (outcome === 'skipped' || outcome === 'unknown') {
          removeHistoryEntry(redoHistory, entry)
          return
        }
        // The vote is still stored: it can still be undone, not redone.
        if (outcome !== 'failed') return
        if (removeHistoryEntry(redoHistory, entry) !== -1) voteHistory.value.push(entry)
      })

    return entry.optionId
  }

  /** Redoes the last undo. Returns its option id, or null if nothing was sent. */
  function redo() {
    if (!deps.isOpen()) {
      return null
    }

    const undone = redoHistory.value.at(-1)

    if (!undone) {
      return null
    }

    redoHistory.value.pop()

    if (deps.getDisplayedCount(undone.optionId) === null) {
      return null
    }

    const entry = historyEntry(undone.optionId, deps.sendCountChange(undone.optionId, 'increment'))
    const epoch = redoEpoch
    voteHistory.value.push(entry)
    void entry.settled.then((outcome) => {
      if (outcome !== 'failed' && outcome !== 'unknown') return
      // An undo pressed meanwhile may have moved the entry to the redo stack.
      const found =
        removeHistoryEntry(voteHistory, entry) !== -1 ||
        removeHistoryEntry(redoHistory, entry) !== -1
      // Not stored: it can still be redone, unless a newer action cleared the
      // redo stack. Maybe stored ('unknown'): never offer it again.
      if (outcome === 'failed' && found && epoch === redoEpoch) redoHistory.value.push(undone)
    })

    return entry.optionId
  }

  const canUndo = computed(() => voteHistory.value.length > 0)
  const canRedo = computed(() => redoHistory.value.length > 0)

  return {
    voteHistory,
    redoHistory,
    canUndo,
    canRedo,
    clearRedoHistory,
    clearHistory,
    passUndoGate,
    bumpRound,
    beginSetCount,
    retainOptions,
    increment,
    undo,
    redo,
  }
}
