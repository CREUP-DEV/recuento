import type { CountOutcome } from '@/composables/useCountHistory'

/**
 * The count changes the admin panel has not settled yet.
 *
 * A change made while a set count of the same option is in flight waits for it:
 * stored first, it would bump the version and get the set count refused.
 */
export function createCountRequestQueue() {
  const inFlight = new Set<Promise<CountOutcome>>()
  const setCounts = new Map<string, Promise<CountOutcome>>()

  /**
   * Starts `run` at once, so the change shows immediately. Before sending, it
   * must await `setCountBefore` when there is one.
   */
  function add(
    optionId: string,
    isSetCount: boolean,
    run: (setCountBefore: Promise<unknown> | undefined) => Promise<CountOutcome>
  ) {
    const settled = run(setCounts.get(optionId))
    inFlight.add(settled)
    if (isSetCount) setCounts.set(optionId, settled)
    void settled.finally(() => {
      inFlight.delete(settled)
      if (setCounts.get(optionId) === settled) setCounts.delete(optionId)
    })
    return settled
  }

  /**
   * Waits for every change in flight. False if one was not stored or got no
   * answer: the counts are not what the operator last saw.
   */
  async function settle() {
    const outcomes = await Promise.all(inFlight)
    return outcomes.every((outcome) => outcome !== 'failed' && outcome !== 'unknown')
  }

  return { add, settle }
}
