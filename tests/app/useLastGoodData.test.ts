import { describe, expect, it } from 'vitest'
import { shallowRef, watch } from 'vue'
import { useLastGoodData } from '@/composables/useLastGoodData'
import { isNotFoundFetchError } from '@/utils/fetchErrors'

// What Nuxt 4.4 does when a refresh fails (nuxt/dist/app/composables/
// asyncData.js): `error` is set, then `data` is reset to `default()`, which is
// undefined. Pages that render `v-if="data"` vanish on one failed SSE refresh.
function failRefresh<T>(data: { value: T | undefined }, error: { value: unknown }) {
  error.value = { statusCode: 500 }
  data.value = undefined
}

describe('useLastGoodData', () => {
  it('puts the last good payload back when a refresh fails', () => {
    const data = shallowRef<{ data: string[] } | undefined>({ data: ['a'] })
    const error = shallowRef<unknown>(undefined)
    useLastGoodData(data)

    failRefresh(data, error)

    expect(data.value).toEqual({ data: ['a'] })
    // The error stays set so the page can still tell.
    expect(error.value).toEqual({ statusCode: 500 })
  })

  it('keeps the newest successful payload', () => {
    const data = shallowRef<{ n: number } | undefined>(undefined)
    useLastGoodData(data)

    data.value = { n: 1 }
    data.value = { n: 2 }
    data.value = undefined

    expect(data.value).toEqual({ n: 2 })
  })

  it('leaves data empty when nothing has loaded yet, so the error state shows', () => {
    const data = shallowRef<{ n: number } | undefined>(undefined)
    const error = shallowRef<unknown>(undefined)
    useLastGoodData(data)

    failRefresh(data, error)

    expect(data.value).toBeUndefined()
  })

  it('ends with the restored payload for a later sync watcher too', () => {
    const data = shallowRef<{ n: number } | undefined>({ n: 1 })
    useLastGoodData(data)
    const seen: Array<{ n: number } | undefined> = []
    watch(data, (value) => seen.push(value), { flush: 'sync' })

    data.value = undefined

    expect(data.value).toEqual({ n: 1 })
    expect(seen.at(-1)).toEqual({ n: 1 })
  })

  it('also restores after a null reset', () => {
    const data = shallowRef<{ n: number } | null | undefined>({ n: 1 })
    useLastGoodData(data)

    data.value = null

    expect(data.value).toEqual({ n: 1 })
  })
})

describe('isNotFoundFetchError', () => {
  it.each([
    [{ statusCode: 404 }, true],
    [{ status: 404 }, true],
    [{ statusCode: 500 }, false],
    [{ statusCode: 401 }, false],
    // A network failure has no status at all: it is not a missing event.
    [{ message: 'fetch failed' }, false],
    [undefined, false],
    [null, false],
  ])('%j gives %s', (error, expected) => {
    expect(isNotFoundFetchError(error)).toBe(expected)
  })
})
