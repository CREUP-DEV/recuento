import type { CountChangeResult } from '@/composables/useOptimisticCounts'
import { COUNT_CHANGE_SKIPPED, type CountOutcome } from '@/composables/useCountHistory'

/** What the admin panel does once a count request has settled. */
export interface CountChangeFollowUp {
  outcome: CountOutcome
  /** Reload the event now. */
  refresh: boolean
  /** Reload it again once the server must have finished with the request. */
  recheck: boolean
  /** 'uncertain': no answer came, the click may be stored. 'error': it was not stored. */
  toast: 'uncertain' | 'error' | null
}

/**
 * A $fetch error without an HTTP response (timeout, dropped connection): the
 * request may still have reached the server and been stored.
 */
export function isCountRequestWithoutResponse(error: unknown) {
  if (typeof error !== 'object' || error === null) return false
  const details = error as { response?: unknown; statusCode?: unknown }
  return !details.response && !details.statusCode
}

/**
 * Maps a settled count change (useOptimisticCounts) to its outcome and the
 * follow-up it needs. 'failed' means the server did not store it (the click is
 * rolled back and the event reloaded); 'unknown' means no answer came, so it is
 * rolled back on screen but may be stored (the event is reloaded now and again
 * later); 'stale' means it settled after the vote was closed or reopened; an
 * undo stopped by its gate ends 'skipped' (or 'stale') with no toast, since the
 * click it undoes already reported its own failure.
 */
export function resolveCountChangeFollowUp(result: CountChangeResult): CountChangeFollowUp {
  if (result.status === 'ok') {
    return { outcome: 'ok', refresh: false, recheck: false, toast: null }
  }
  if (result.error === COUNT_CHANGE_SKIPPED) {
    return {
      outcome: result.status === 'stale' ? 'stale' : 'skipped',
      refresh: false,
      recheck: false,
      toast: null,
    }
  }
  if (result.status === 'failed' && isCountRequestWithoutResponse(result.error)) {
    return { outcome: 'unknown', refresh: true, recheck: true, toast: 'uncertain' }
  }
  return {
    outcome: result.status,
    refresh: result.status === 'failed',
    recheck: false,
    // The click was not stored, even if the vote has closed since.
    toast: result.error !== undefined ? 'error' : null,
  }
}
