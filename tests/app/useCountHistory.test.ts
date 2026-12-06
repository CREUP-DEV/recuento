import { describe, expect, it } from 'vitest'
import {
  COUNT_CHANGE_SKIPPED,
  type CountOutcome,
  type CountUndoGate,
  useCountHistory,
} from '@/composables/useCountHistory'

// A controllable promise.
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

interface FakeRequest {
  optionId: string
  action: 'increment' | 'decrement'
  /** Set once the request got past the undo gate (AdminVotePanel's $fetch). */
  sent: boolean
  /** Resolve it to answer the request. */
  respond: (outcome: CountOutcome) => void
}

// Drives the real composable with a fake sendCountChange that does what
// AdminVotePanel's does: apply the change at once, run the undo gate before
// "sending", map the skip sentinel to 'skipped' and roll back what was not
// stored.
function setup(initialCounts: Record<string, number> = { a: 5, b: 5 }) {
  const state = { open: true, counts: { ...initialCounts } }
  const requests: FakeRequest[] = []

  const history = useCountHistory({
    isOpen: () => state.open,
    getDisplayedCount: (optionId) => state.counts[optionId] ?? null,
    sendCountChange: (optionId, action, gate?: CountUndoGate) => {
      const delta = action === 'increment' ? 1 : -1
      const response = deferred<CountOutcome>()
      const request: FakeRequest = { optionId, action, sent: false, respond: response.resolve }
      requests.push(request)
      state.counts[optionId]! += delta
      return (async (): Promise<CountOutcome> => {
        try {
          if (gate) await history.passUndoGate(optionId, gate)
        } catch (error) {
          if (error !== COUNT_CHANGE_SKIPPED) throw error
          state.counts[optionId]! -= delta
          return 'skipped'
        }
        request.sent = true
        const outcome = await response.promise
        if (outcome !== 'ok') state.counts[optionId]! -= delta
        return outcome
      })()
    },
  })

  const sent = () => requests.filter((r) => r.sent).map((r) => `${r.action} ${r.optionId}`)
  const last = () => requests.at(-1)!
  return { state, history, requests, sent, last }
}

describe('useCountHistory', () => {
  it('sends the undo of a stored click once, and only after that click settles', async () => {
    const { state, history, sent, requests } = setup()
    void history.increment('a')
    expect(sent()).toEqual(['increment a'])
    expect(history.undo()).toBe('a')
    expect(state.counts.a, 'the undo shows at once').toBe(5)
    expect(history.voteHistory.value).toHaveLength(0)
    expect(history.redoHistory.value).toHaveLength(1)
    await tick()
    expect(sent(), 'waits for the click it undoes').toEqual(['increment a'])

    requests[0]!.respond('ok')
    await tick()
    expect(sent()).toEqual(['increment a', 'decrement a'])
    requests[1]!.respond('ok')
    await tick()
    expect(sent()).toHaveLength(2)
    expect(state.counts.a).toBe(5)
    expect(history.redoHistory.value, 'a stored undo can be redone').toHaveLength(1)
    expect(history.voteHistory.value).toHaveLength(0)
  })

  it.each(['failed', 'unknown', 'stale', 'skipped'] as const)(
    'never sends the undo of a click whose increment ended %s, nor offers a redo',
    async (outcome) => {
      const { state, history, sent, requests } = setup()
      void history.increment('a')
      expect(history.undo()).toBe('a')
      requests[0]!.respond(outcome)
      await tick()
      expect(sent()).toEqual(['increment a'])
      expect(history.redoHistory.value).toHaveLength(0)
      expect(history.voteHistory.value).toHaveLength(0)
      expect(history.canRedo.value).toBe(false)
      // Both the click and its skipped undo were rolled back.
      expect(state.counts.a).toBe(5)
    }
  )

  it('drops a waiting undo when a set-count on the same option happens meanwhile', async () => {
    const { history, sent, requests } = setup()
    void history.increment('a')
    history.undo()
    history.beginSetCount('a')
    expect(history.voteHistory.value).toHaveLength(0)
    expect(history.redoHistory.value).toHaveLength(0)
    requests[0]!.respond('ok')
    await tick()
    expect(sent()).toEqual(['increment a'])
  })

  it('drops a waiting undo when the vote is closed or reopened meanwhile', async () => {
    const { history, sent, requests } = setup()
    void history.increment('a')
    history.undo()
    history.bumpRound()
    requests[0]!.respond('ok')
    await tick()
    expect(sent()).toEqual(['increment a'])
    expect(history.redoHistory.value, 'a skipped undo is never offered again').toHaveLength(0)
  })

  it('still sends a waiting undo after a set-count on another option', async () => {
    const { history, sent, requests } = setup()
    void history.increment('a')
    history.undo()
    history.beginSetCount('b')
    requests[0]!.respond('ok')
    await tick()
    expect(sent()).toEqual(['increment a', 'decrement a'])
  })

  it('puts the entry back in the history when the undo fails', async () => {
    const { history, requests } = setup()
    void history.increment('a')
    requests[0]!.respond('ok')
    await tick()
    const entry = history.voteHistory.value[0]
    history.undo()
    await tick()
    requests[1]!.respond('failed')
    await tick()
    expect(history.voteHistory.value).toEqual([entry])
    expect(history.voteHistory.value[0]).toBe(entry)
    expect(history.redoHistory.value).toHaveLength(0)
  })

  it('does not put a failed undo back once a set-count cleared the history meanwhile', async () => {
    const { history, requests } = setup()
    void history.increment('a')
    requests[0]!.respond('ok')
    await tick()
    history.undo()
    await tick()
    // The decrement is already sent; the set-count clears both stacks.
    history.beginSetCount('a')
    requests[1]!.respond('failed')
    await tick()
    expect(history.voteHistory.value).toHaveLength(0)
    expect(history.redoHistory.value).toHaveLength(0)
  })

  it('does not put a failed undo back once a new click cleared the redo stack', async () => {
    const { history, requests } = setup()
    void history.increment('a')
    requests[0]!.respond('ok')
    await tick()
    history.undo()
    await tick()
    void history.increment('b')
    requests[1]!.respond('failed')
    await tick()
    expect(history.voteHistory.value.map((entry) => entry.optionId)).toEqual(['b'])
    expect(history.redoHistory.value).toHaveLength(0)
  })

  it('forgets an undo that got no answer: neither undo nor redo again', async () => {
    const { history, requests } = setup()
    void history.increment('a')
    requests[0]!.respond('ok')
    await tick()
    history.undo()
    await tick()
    requests[1]!.respond('unknown')
    await tick()
    expect(history.voteHistory.value).toHaveLength(0)
    expect(history.redoHistory.value).toHaveLength(0)
  })

  it.each(['failed', 'unknown'] as const)(
    'removes a click whose increment ended %s from the history',
    async (outcome) => {
      const { history, requests } = setup()
      const result = history.increment('a')
      expect(history.voteHistory.value).toHaveLength(1)
      requests[0]!.respond(outcome)
      await expect(result).resolves.toBe(outcome)
      expect(history.voteHistory.value).toHaveLength(0)
      expect(history.redoHistory.value).toHaveLength(0)
    }
  )

  // A stored click, undone: the redo stack holds one entry for option a.
  async function withUndoneClick() {
    const ctx = setup()
    void ctx.history.increment('a')
    ctx.requests[0]!.respond('ok')
    await tick()
    ctx.history.undo()
    await tick()
    ctx.requests[1]!.respond('ok')
    await tick()
    expect(ctx.history.redoHistory.value).toHaveLength(1)
    return ctx
  }

  it('offers a failed redo again', async () => {
    const { history, sent, last } = await withUndoneClick()
    const undone = history.redoHistory.value[0]
    expect(history.redo()).toBe('a')
    expect(sent()).toEqual(['increment a', 'decrement a', 'increment a'])
    expect(history.redoHistory.value).toHaveLength(0)
    expect(history.voteHistory.value).toHaveLength(1)
    last().respond('failed')
    await tick()
    expect(history.voteHistory.value).toHaveLength(0)
    expect(history.redoHistory.value).toEqual([undone])
  })

  it('does not offer a failed redo again once a newer action cleared the redo stack', async () => {
    const { history, requests } = await withUndoneClick()
    history.redo()
    const redoRequest = requests.at(-1)!
    // A new click clears the redo stack (and bumps the redo epoch).
    void history.increment('b')
    redoRequest.respond('failed')
    await tick()
    expect(history.redoHistory.value).toHaveLength(0)
    expect(history.voteHistory.value.map((entry) => entry.optionId)).toEqual(['b'])
  })

  it('does not offer a failed redo again once its entry was dropped from the history', async () => {
    const { history, last } = await withUndoneClick()
    history.redo()
    // Option a removed elsewhere: its entry leaves the history without a new
    // action bumping the redo epoch.
    history.retainOptions(new Set(['b']))
    last().respond('failed')
    await tick()
    expect(history.redoHistory.value).toHaveLength(0)
    expect(history.voteHistory.value).toHaveLength(0)
  })

  it('offers a failed redo again when an undo moved it to the redo stack meanwhile', async () => {
    const { history, requests, sent } = await withUndoneClick()
    const undone = history.redoHistory.value[0]
    history.redo()
    const redoRequest = requests.at(-1)!
    // Undo pressed while the redo is in flight: its entry moves to the redo stack.
    expect(history.undo()).toBe('a')
    expect(history.redoHistory.value).toHaveLength(1)
    expect(history.redoHistory.value[0]).not.toBe(undone)
    redoRequest.respond('failed')
    await tick()
    expect(sent(), 'the undo of a failed redo is never sent').toEqual([
      'increment a',
      'decrement a',
      'increment a',
    ])
    expect(history.voteHistory.value).toHaveLength(0)
    expect(history.redoHistory.value).toEqual([undone])
    expect(history.redoHistory.value[0]).toBe(undone)
  })

  it('uses up a redo for an option that no longer shows a count', async () => {
    const { state, history, requests } = await withUndoneClick()
    delete state.counts.a
    expect(history.redo()).toBeNull()
    expect(history.redoHistory.value).toHaveLength(0)
    expect(history.voteHistory.value).toHaveLength(0)
    expect(requests).toHaveLength(2)
  })

  it('sends nothing for a click on an option that does not exist', async () => {
    const { history, requests } = setup()
    const result = history.increment('zzz')
    expect(requests).toHaveLength(0)
    expect(history.voteHistory.value).toHaveLength(0)
    await expect(result).resolves.toBeNull()
  })

  it('never offers a redo that got no answer again', async () => {
    const { history, last } = await withUndoneClick()
    history.redo()
    last().respond('unknown')
    await tick()
    expect(history.redoHistory.value).toHaveLength(0)
    expect(history.voteHistory.value).toHaveLength(0)
  })

  it('does nothing on undo when the option already shows 0, and drops the entry', async () => {
    const { state, history, requests } = setup({ a: 0 })
    void history.increment('a')
    requests[0]!.respond('ok')
    await tick()
    // Another session (SSE) brought the count back to 0.
    state.counts.a = 0
    expect(history.undo()).toBeNull()
    expect(requests).toHaveLength(1)
    expect(history.voteHistory.value).toHaveLength(0)
    expect(history.redoHistory.value).toHaveLength(0)
  })

  it('does nothing on undo or increment while the vote is closed', async () => {
    const { state, history, requests } = await withUndoneClick()
    void history.increment('b')
    requests.at(-1)!.respond('ok')
    await tick()
    state.open = false
    expect(history.undo()).toBeNull()
    expect(history.redo()).toBeNull()
    await expect(history.increment('a')).resolves.toBeNull()
    expect(requests).toHaveLength(3)
    expect(history.voteHistory.value).toHaveLength(1)
    expect(history.redoHistory.value).toHaveLength(0)
  })

  it('does nothing on redo while the vote is closed', async () => {
    const { state, history, requests } = await withUndoneClick()
    state.open = false
    expect(history.redo()).toBeNull()
    expect(requests).toHaveLength(2)
    expect(history.redoHistory.value).toHaveLength(1)
  })

  it('keeps only the history of options that still exist', async () => {
    const { history, requests } = setup({ a: 5, b: 5, c: 5 })
    void history.increment('a')
    void history.increment('b')
    void history.increment('c')
    for (const request of requests) request.respond('ok')
    await tick()
    history.undo()
    await tick()
    requests.at(-1)!.respond('ok')
    await tick()
    expect(history.redoHistory.value.map((entry) => entry.optionId)).toEqual(['c'])
    history.retainOptions(new Set(['b']))
    expect(history.voteHistory.value.map((entry) => entry.optionId)).toEqual(['b'])
    expect(history.redoHistory.value).toHaveLength(0)
  })
})
