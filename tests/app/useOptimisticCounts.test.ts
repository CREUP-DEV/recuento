import { nextTick, reactive } from 'vue'
import { describe, expect, it } from 'vitest'
import {
  type CountChangeResult,
  type CountedOption,
  useOptimisticCounts,
} from '@/composables/useOptimisticCounts'

type StoredRow = { count: number; version?: number }

// A controllable request.
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))

// Plain (non-reactive) props on purpose: the watch only sees the first
// snapshot, so later ones reach the composable through displayedCount alone.
function setup(initial = { count: 10, version: 5 }) {
  const props: { options: CountedOption[] } = { options: [{ id: 'a', ...initial }] }
  const counts = useOptimisticCounts(() => props.options)
  const shown = () => counts.displayedCount(props.options[0]!)
  return { props, counts, shown }
}

describe('useOptimisticCounts', () => {
  it('ends a burst with out-of-order responses at the newest state without dropping', async () => {
    const { counts, shown } = setup()
    const r1 = deferred<StoredRow>()
    const r2 = deferred<StoredRow>()
    const r3 = deferred<StoredRow>()
    const p1 = counts.change('a', 1, () => r1.promise)
    const p2 = counts.change('a', 1, () => r2.promise)
    const p3 = counts.change('a', 1, () => r3.promise)
    expect(shown()).toBe(13)
    // Commits 11 (v6), 12 (v7), 13 (v8); responses arrive out of order.
    r2.resolve({ count: 12, version: 7 })
    await tick()
    expect(shown(), 'frozen during the burst').toBe(13)
    r3.resolve({ count: 13, version: 8 })
    await tick()
    expect(shown()).toBe(13)
    // The oldest arrives last.
    r1.resolve({ count: 11, version: 6 })
    await Promise.all([p1, p2, p3])
    expect(shown(), 'newest version wins, not the last to arrive').toBe(13)
  })

  it('lets a set-count that committed after a racing +1 win', async () => {
    const { counts, shown } = setup()
    const inc = deferred<StoredRow>()
    const set = deferred<StoredRow>()
    const p1 = counts.change('a', 1, () => inc.promise)
    // Set-count 5 from a displayed 11.
    const p2 = counts.change('a', 5 - 11, () => set.promise)
    expect(shown()).toBe(5)
    // The +1 committed first (v6), the set-count after it (v7).
    set.resolve({ count: 5, version: 7 })
    await tick()
    // The +1 response arrives last.
    inc.resolve({ count: 11, version: 6 })
    await Promise.all([p1, p2])
    expect(shown(), 'set-count committed later and wins').toBe(5)
  })

  it('ignores an older snapshot after the burst and shows a newer one', async () => {
    const { props, counts, shown } = setup()
    await counts.change('a', 1, async () => ({ count: 11, version: 6 }))
    expect(shown()).toBe(11)
    // A stale refresh lands late.
    props.options = [{ id: 'a', count: 10, version: 5 }]
    expect(shown(), 'stale snapshot ignored').toBe(11)
    // Another device counted.
    props.options = [{ id: 'a', count: 14, version: 9 }]
    expect(shown(), 'newer snapshot from another device shows').toBe(14)
  })

  it('does not double count a snapshot that already includes an in-flight click', async () => {
    const { props, counts, shown } = setup()
    const r = deferred<StoredRow>()
    const p = counts.change('a', 1, () => r.promise)
    // SSE echo before the response.
    props.options = [{ id: 'a', count: 11, version: 6 }]
    expect(shown(), 'no double count mid-burst').toBe(11)
    r.resolve({ count: 11, version: 6 })
    await p
    expect(shown()).toBe(11)
  })

  // Which pending response settles next, given how many are pending and how
  // many have settled. Named and deterministic, so a failure names its order.
  type PickNext = (pendingCount: number, settled: number) => number
  const responseOrders: Array<[string, () => PickNext]> = [
    ['oldest first', () => () => 0],
    ['newest first', () => (pendingCount) => pendingCount - 1],
    ['alternating', () => (pendingCount, settled) => (settled % 2 ? pendingCount - 1 : 0)],
    [
      'seeded LCG (seed 42)',
      () => {
        let state = 42
        return (pendingCount) => {
          state = (Math.imul(state, 1664525) + 1013904223) >>> 0
          return Math.floor((state / 2 ** 32) * pendingCount)
        }
      },
    ],
  ]

  it.each(responseOrders)(
    'converges with responses alone on a hidden vote (50 fast clicks, %s)',
    async (_name, makePickNext) => {
      const pickNext = makePickNext()
      let settled = 0
      const settleNext = (pending: Array<() => void>) =>
        pending.splice(pickNext(pending.length, settled++), 1)[0]!()
      const { counts, shown } = setup({ count: 0, version: 0 })
      let db = 0
      let version = 0
      const pending: Array<() => void> = []
      const all: Promise<CountChangeResult>[] = []
      for (let i = 0; i < 50; i++) {
        all.push(
          counts.change(
            'a',
            1,
            () =>
              new Promise<StoredRow>((resolve) => {
                db++
                version++
                const stored = { count: db, version }
                pending.push(() => resolve(stored))
              })
          )
        )
        // Yield after each settle so the response is processed before the
        // next click: the burst stays open (two still in flight) and its
        // number must stay frozen at the clicks, not at what has come back.
        if (pending.length > 2) {
          settleNext(pending)
          await tick()
        }
        expect(shown(), 'shows every click while counting').toBe(i + 1)
      }
      while (pending.length) settleNext(pending)
      await Promise.all(all)
      expect(shown()).toBe(50)
    }
  )

  it('rolls back only the click whose request failed', async () => {
    const { counts, shown } = setup()
    const ok = deferred<StoredRow>()
    const bad = deferred<StoredRow>()
    const p1 = counts.change('a', 1, () => ok.promise)
    const p2 = counts.change('a', 1, () => bad.promise)
    expect(shown()).toBe(12)
    bad.reject(new Error('network'))
    const r2 = await p2
    expect(r2.status).toBe('failed')
    expect(shown(), 'failed click removed, the other still shown').toBe(11)
    ok.resolve({ count: 11, version: 6 })
    await p1
    expect(shown()).toBe(11)
  })

  it('treats requests from before reset() as stale and changes nothing', async () => {
    const { props, counts, shown } = setup()
    const old = deferred<StoredRow>()
    const p = counts.change('a', 1, () => old.promise)
    counts.reset()
    props.options = [{ id: 'a', count: 10, version: 5 }]
    expect(shown()).toBe(10)
    old.reject(new Error('409'))
    const r = await p
    expect(r.status).toBe('stale')
    expect(shown()).toBe(10)
  })

  it('handles a decrement and reports newer confirmed states with newerThan', async () => {
    const { props, counts, shown } = setup({ count: 1, version: 3 })
    await counts.change('a', -1, async () => ({ count: 0, version: 4 }))
    expect(shown()).toBe(0)
    expect(counts.newerThan(props.options[0]!)).toEqual({ count: 0, version: 4 })
    props.options = [{ id: 'a', count: 0, version: 4 }]
    expect(counts.newerThan(props.options[0]!)).toBeNull()
  })

  it('does not step back when an older snapshot follows a newer one from another session', async () => {
    const props = reactive<{ options: CountedOption[] }>({
      options: [{ id: 'a', count: 10, version: 5 }],
    })
    const counts = useOptimisticCounts(() => props.options)
    const shown = () => counts.displayedCount(props.options[0]!)
    props.options = [{ id: 'a', count: 14, version: 9 }]
    await nextTick()
    expect(shown()).toBe(14)
    props.options = [{ id: 'a', count: 12, version: 7 }]
    await nextTick()
    expect(shown()).toBe(14)
  })

  it('reports a request that throws before sending as failed, with the thrown error', async () => {
    const { counts, shown } = setup({ count: 5, version: 1 })
    const SKIP = Symbol('skip')
    const inc = deferred<StoredRow>()
    let decrementSent = false
    const pInc = counts.change('a', 1, () => inc.promise)
    const incOutcome = pInc.then((result) => result.status)
    expect(shown()).toBe(6)
    const pDec = counts.change('a', -1, async () => {
      if ((await incOutcome) !== 'ok') throw SKIP
      decrementSent = true
      return { count: 5, version: 3 }
    })
    expect(shown()).toBe(5)
    inc.reject(new Error('500'))
    const [rInc, rDec] = await Promise.all([pInc, pDec])
    expect(rInc.status).toBe('failed')
    expect(rDec.status).toBe('failed')
    expect(rDec.status === 'failed' ? rDec.error : undefined).toBe(SKIP)
    expect(decrementSent).toBe(false)
    expect(shown()).toBe(5)
  })

  it('treats rows without a version (an older server) as the truth', async () => {
    const props = reactive<{ options: CountedOption[] }>({
      options: [{ id: 'a', count: 10, version: 5 }],
    })
    const counts = useOptimisticCounts(() => props.options)
    const shown = () => counts.displayedCount(props.options[0]!)
    await counts.change('a', 1, async () => ({ count: 11, version: 6 }))
    props.options = [{ id: 'a', count: 13 }]
    await nextTick()
    expect(shown()).toBe(13)
    expect(counts.newerThan(props.options[0]!)).toBeNull()
    await counts.change('a', 1, async () => ({ count: 14 }))
    props.options = [{ id: 'a', count: 14 }]
    await nextTick()
    expect(shown()).toBe(14)
  })
})
