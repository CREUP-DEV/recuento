import { ref, watch } from 'vue'

export interface CountEditDeps {
  /** The option as shown now; `version` is missing where counts have none (/local). */
  option: () => { count: number; version?: number }
  /** Whether the count takes edits. Turning false drops an edit in progress. */
  canEdit: () => boolean
  submit: (count: number, expectedVersion: number | undefined) => void
}

/**
 * Editing a count by hand in VoteOptionRow. Each edit ends once: Enter and
 * Escape remove the focused input, which fires a blur too, and that blur must
 * not submit again (or submit a cancelled edit).
 *
 * The version is the one shown when the edit started, so the server can refuse
 * a number typed over votes that arrived meanwhile.
 */
export function useCountEdit(deps: CountEditDeps) {
  // A number once typed into: v-model casts the value of a number input.
  const countInput = ref<string | number>('')
  const isEditingCount = ref(false)
  let started: { count: number; version?: number } = { count: 0 }

  function startEditingCount() {
    if (isEditingCount.value || !deps.canEdit()) return
    const { count, version } = deps.option()
    started = { count, version }
    countInput.value = String(count)
    isEditingCount.value = true
  }

  function confirmCount() {
    if (!isEditingCount.value) return
    isEditingCount.value = false

    const text = String(countInput.value).trim()
    const count = Number(text)
    if (text === '' || !Number.isSafeInteger(count) || count < 0) return
    // Left as it was, or already the current count: nothing to store.
    if (count === started.count || count === deps.option().count) return
    deps.submit(count, started.version)
  }

  function cancelCountEdit() {
    isEditingCount.value = false
  }

  watch(deps.canEdit, (canEdit) => {
    if (!canEdit) cancelCountEdit()
  })

  return { countInput, isEditingCount, startEditingCount, confirmCount, cancelCountEdit }
}
