import { describe, expect, it } from 'vitest'
import type { CountOutcome } from '@/composables/useCountHistory'
import { createCountRequestQueue } from '@/utils/countRequestQueue'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('createCountRequestQueue', () => {
  it('holds a click behind a set count of its option only, and settles after both', async () => {
    const queue = createCountRequestQueue()
    const setCount = deferred<CountOutcome>()
    const sent: string[] = []
    const click = (optionId: string) =>
      queue.add(optionId, false, async (setCountBefore) => {
        if (setCountBefore) await setCountBefore
        sent.push(optionId)
        return 'ok'
      })

    void queue.add('a', true, () => setCount.promise)
    void click('a')
    void click('b')
    const settled = queue.settle()
    await tick()
    expect(sent).toEqual(['b'])

    setCount.resolve('ok')
    await expect(settled).resolves.toBe(true)
    expect(sent).toEqual(['b', 'a'])
  })

  it.each(['failed', 'unknown'] as const)('reports a change that ended %s', async (outcome) => {
    const queue = createCountRequestQueue()
    void queue.add('a', true, async () => outcome)
    await expect(queue.settle()).resolves.toBe(false)
    // Already reported: it does not block the next close.
    await expect(queue.settle()).resolves.toBe(true)
  })
})
