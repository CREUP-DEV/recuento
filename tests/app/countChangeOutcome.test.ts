import { describe, expect, it } from 'vitest'
import { COUNT_CHANGE_SKIPPED } from '@/composables/useCountHistory'
import {
  isCountRequestWithoutResponse,
  resolveCountChangeFollowUp,
} from '@/utils/countChangeOutcome'

const httpError = { statusCode: 409, response: { status: 409 } }
const timeout = new Error('The operation was aborted due to timeout')

describe('isCountRequestWithoutResponse', () => {
  it('is true for an error without status or response', () => {
    expect(isCountRequestWithoutResponse(timeout)).toBe(true)
  })

  it('is false for an HTTP error and for non-objects', () => {
    expect(isCountRequestWithoutResponse(httpError)).toBe(false)
    expect(isCountRequestWithoutResponse({ statusCode: 500 })).toBe(false)
    expect(isCountRequestWithoutResponse({ response: {} })).toBe(false)
    expect(isCountRequestWithoutResponse(null)).toBe(false)
    expect(isCountRequestWithoutResponse('boom')).toBe(false)
  })
})

describe('resolveCountChangeFollowUp', () => {
  it('a stored click needs nothing more', () => {
    expect(resolveCountChangeFollowUp({ status: 'ok' })).toEqual({
      outcome: 'ok',
      refresh: false,
      recheck: false,
      toast: null,
    })
  })

  it('an undo stopped by its gate is skipped silently', () => {
    expect(resolveCountChangeFollowUp({ status: 'failed', error: COUNT_CHANGE_SKIPPED })).toEqual({
      outcome: 'skipped',
      refresh: false,
      recheck: false,
      toast: null,
    })
    expect(resolveCountChangeFollowUp({ status: 'stale', error: COUNT_CHANGE_SKIPPED })).toEqual({
      outcome: 'stale',
      refresh: false,
      recheck: false,
      toast: null,
    })
  })

  it('no answer: unknown, reload now and later, warn', () => {
    expect(resolveCountChangeFollowUp({ status: 'failed', error: timeout })).toEqual({
      outcome: 'unknown',
      refresh: true,
      recheck: true,
      toast: 'uncertain',
    })
  })

  it('an HTTP error: failed, reload, show the error', () => {
    expect(resolveCountChangeFollowUp({ status: 'failed', error: httpError })).toEqual({
      outcome: 'failed',
      refresh: true,
      recheck: false,
      toast: 'error',
    })
  })

  it('a stale request still reports its error but reloads nothing', () => {
    expect(resolveCountChangeFollowUp({ status: 'stale', error: httpError })).toEqual({
      outcome: 'stale',
      refresh: false,
      recheck: false,
      toast: 'error',
    })
    // Even without a response: the new round is not touched.
    expect(resolveCountChangeFollowUp({ status: 'stale', error: timeout })).toMatchObject({
      outcome: 'stale',
      refresh: false,
      recheck: false,
    })
    expect(resolveCountChangeFollowUp({ status: 'stale' })).toEqual({
      outcome: 'stale',
      refresh: false,
      recheck: false,
      toast: null,
    })
  })
})
