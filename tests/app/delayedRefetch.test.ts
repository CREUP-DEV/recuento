import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDelayedRefetch } from '@/utils/delayedRefetch'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('createDelayedRefetch', () => {
  it('runs synchronously when the delay is 0', () => {
    const run = vi.fn()
    const refetch = createDelayedRefetch(run, () => 0)
    refetch.request()
    expect(run).toHaveBeenCalledOnce()
    refetch.request()
    expect(run, 'no merging without a delay').toHaveBeenCalledTimes(2)
  })

  it('merges requests made while one waits', () => {
    const run = vi.fn()
    const refetch = createDelayedRefetch(run, () => 500)
    refetch.request()
    vi.advanceTimersByTime(300)
    refetch.request()
    refetch.request()
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(199)
    expect(run, 'the first request sets the time').not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(5_000)
    expect(run).toHaveBeenCalledOnce()
  })

  it('arms a new timer for a request after the run, including one made during it', () => {
    let runs = 0
    const run = vi.fn(() => {
      runs++
      // Called from the timer, after `refetch` below is initialised.
      if (runs === 1) refetch.request()
    })
    const refetch = createDelayedRefetch(run, () => 500)
    refetch.request()
    vi.advanceTimersByTime(500)
    expect(run).toHaveBeenCalledOnce()
    vi.advanceTimersByTime(500)
    expect(run, 'the request made during the run got its own timer').toHaveBeenCalledTimes(2)
    refetch.request()
    vi.advanceTimersByTime(500)
    expect(run).toHaveBeenCalledTimes(3)
  })

  it('reads the delay on every request', () => {
    const run = vi.fn()
    let delay = 500
    const refetch = createDelayedRefetch(run, () => delay)
    refetch.request()
    vi.advanceTimersByTime(500)
    delay = 0
    refetch.request()
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('cancel() prevents the pending run', () => {
    const run = vi.fn()
    const refetch = createDelayedRefetch(run, () => 500)
    refetch.request()
    refetch.cancel()
    vi.advanceTimersByTime(5_000)
    expect(run).not.toHaveBeenCalled()
    refetch.request()
    vi.advanceTimersByTime(500)
    expect(run, 'usable again after cancel').toHaveBeenCalledOnce()
  })
})
