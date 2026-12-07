export interface DelayedRefetch {
  /** Runs `run` after the delay; requests made while one waits merge into it. */
  request(): void
  /** Drops a pending run. */
  cancel(): void
}

/**
 * Schedules a reload after `delayMs()` (read on every request, typically the
 * tab's share of VOTE_REFETCH_SPREAD_MS). A delay of 0 runs synchronously.
 * Any refetch-guard ticket must be taken inside `run`, so it is taken when the
 * request is actually sent and not when it was scheduled.
 */
export function createDelayedRefetch(run: () => unknown, delayMs: () => number): DelayedRefetch {
  let timer: ReturnType<typeof setTimeout> | null = null

  function request() {
    if (timer) return
    const delay = delayMs()
    if (!(delay > 0)) {
      run()
      return
    }
    timer = setTimeout(() => {
      // Cleared first, so a request made during the run arms a new timer.
      timer = null
      run()
    }, delay)
  }

  function cancel() {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  return { request, cancel }
}
