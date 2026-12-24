import { ref, watch } from 'vue'

export interface CountedOption {
  id: string
  count: number
  /** Bumped by every count change on the server; higher means newer. */
  version?: number
}

export interface CountState {
  count: number
  version: number
}

export type CountChangeResult =
  | { status: 'ok' }
  | { status: 'failed'; error: unknown }
  // Settled after reset() (vote closed or reopened): it must not touch the
  // state, history or toasts of the new round.
  | { status: 'stale'; error?: unknown }

interface Burst {
  /** What the panel showed when the first click of the burst went out. */
  base: number
  /** Clicks sent in this burst that have not failed. */
  delta: number
  inFlight: number
}

/**
 * Optimistic vote counts for the admin panel.
 *
 * The server count is the truth, and every count change returns the row with a
 * `version` the server bumps each time. The newest state per option (highest
 * version, from a response, an SSE snapshot or a reload) is kept, so a response
 * that arrives late or an older snapshot can never move a count backwards.
 *
 * While an option has requests in flight its number is frozen at what it
 * showed when the burst began, plus the clicks of the burst: responses and
 * snapshots arriving meanwhile may or may not include those clicks yet, and
 * mixing them in would make the number jump. Once the last request settles,
 * the newest confirmed state includes every click of the burst and replaces it.
 */
export function useOptimisticCounts(getOptions: () => CountedOption[]) {
  const confirmed = ref<Record<string, CountState>>({})
  const bursts = ref<Record<string, Burst>>({})
  let generation = 0

  function serverState(option: CountedOption): CountState {
    const fromProps: CountState = { count: option.count, version: option.version ?? -1 }
    // A row without a version comes from a server that does not version counts
    // (an image rolled back with this tab open): it is the truth.
    if (typeof option.version !== 'number') return fromProps
    const known = confirmed.value[option.id]
    return known && known.version > fromProps.version ? known : fromProps
  }

  function displayedCount(option: CountedOption) {
    const burst = bursts.value[option.id]
    if (burst) return Math.max(0, burst.base + burst.delta)
    return Math.max(0, serverState(option).count)
  }

  /** The version of the newest known count, to send with a set count. */
  function currentVersion(option: CountedOption) {
    return typeof option.version === 'number' ? serverState(option).version : undefined
  }

  function confirm(optionId: string, state: CountState) {
    const known = confirmed.value[optionId]
    if (known && known.version >= state.version) return
    confirmed.value = { ...confirmed.value, [optionId]: state }
  }

  function forget(optionId: string) {
    if (!(optionId in confirmed.value)) return
    confirmed.value = Object.fromEntries(
      Object.entries(confirmed.value).filter(([entryId]) => entryId !== optionId)
    )
  }

  // Every snapshot the panel receives (reload, SSE) is a confirmed state too,
  // so one that arrives late can never move a count back.
  watch(
    getOptions,
    (options) => {
      for (const option of options) {
        if (typeof option.version === 'number') {
          confirm(option.id, { count: option.count, version: option.version })
        } else {
          forget(option.id)
        }
      }
    },
    { immediate: true }
  )

  function setBurst(optionId: string, burst: Burst | null) {
    const others = Object.fromEntries(
      Object.entries(bursts.value).filter(([entryId]) => entryId !== optionId)
    )
    bursts.value = burst ? { ...others, [optionId]: burst } : others
  }

  /**
   * Applies `delta` at once and runs `send`. `send` resolves to the stored row
   * (`count` and `version`), or null when the server returned no row.
   */
  async function change(
    optionId: string,
    delta: number,
    send: () => Promise<{ count: number; version?: number } | null | undefined>
  ): Promise<CountChangeResult> {
    const option = getOptions().find((entry) => entry.id === optionId)
    if (!option) return { status: 'failed', error: null }

    const startedIn = generation
    const current = bursts.value[optionId] ?? {
      base: displayedCount(option),
      delta: 0,
      inFlight: 0,
    }
    setBurst(optionId, { ...current, delta: current.delta + delta, inFlight: current.inFlight + 1 })

    let failed = false
    let error: unknown
    let stored: { count: number; version?: number } | null | undefined
    try {
      stored = await send()
    } catch (caught) {
      failed = true
      error = caught
    }

    if (startedIn !== generation) return { status: 'stale', error }

    if (stored && typeof stored.count === 'number') {
      if (typeof stored.version === 'number') {
        confirm(optionId, { count: stored.count, version: stored.version })
      } else {
        forget(optionId)
      }
    }

    const burst = bursts.value[optionId]
    if (burst) {
      const inFlight = burst.inFlight - 1
      setBurst(
        optionId,
        inFlight > 0
          ? { ...burst, inFlight, delta: failed ? burst.delta - delta : burst.delta }
          : null
      )
    }

    return failed ? { status: 'failed', error } : { status: 'ok' }
  }

  /** The newest confirmed state, if it is newer than what `option` carries. */
  function newerThan(option: CountedOption): CountState | null {
    if (typeof option.version !== 'number') return null
    const known = confirmed.value[option.id]
    return known && known.version > option.version ? known : null
  }

  function hasPending(optionId: string) {
    return Boolean(bursts.value[optionId])
  }

  /** Forget what is in flight (vote closed or reopened). Confirmed states stay. */
  function reset() {
    generation++
    bursts.value = {}
  }

  return { displayedCount, currentVersion, change, newerThan, hasPending, reset }
}
