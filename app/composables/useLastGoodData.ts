import { watch, type Ref } from 'vue'

/**
 * Keeps a useFetch result on screen once it has loaded. When a refresh fails,
 * Nuxt sets `error` and resets `data` to its default (undefined), so a single
 * failed SSE-triggered refresh would blank the page. This puts the last good
 * payload back; `error` stays set.
 */
export function useLastGoodData<T>(data: Ref<T>) {
  let last: T | undefined
  watch(
    data,
    (value) => {
      if (value !== null && value !== undefined) last = value
      else if (last !== undefined) data.value = last
    },
    { immediate: true, flush: 'sync' }
  )
}
