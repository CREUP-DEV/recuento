export type ErrorDescriptionKey =
  | 'errors.notFoundDescription'
  | 'errors.forbiddenDescription'
  | 'errors.serverDescription'
  | 'errors.genericDescription'

/** The HTTP status of a NuxtError, a $fetch error or an H3Error, if any. */
export function getErrorStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined
  const { status, statusCode } = error as { status?: unknown; statusCode?: unknown }
  if (typeof status === 'number') return status
  if (typeof statusCode === 'number') return statusCode
  return undefined
}

/** A translated description by status, never the raw server message. */
export function getErrorDescriptionKey(status: number | undefined): ErrorDescriptionKey {
  if (status === 404 || status === 410) return 'errors.notFoundDescription'
  if (status === 401 || status === 403) return 'errors.forbiddenDescription'
  if (status !== undefined && status >= 500) return 'errors.serverDescription'
  return 'errors.genericDescription'
}

/**
 * The message key a page attached on purpose (`createError({ data: {
 * messageKey: 'errors.voteNotFound' } })`). Only `errors.*` keys qualify, so a
 * server error's data never decides what the error page says.
 */
export function getErrorPageMessageKey(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  let data = (error as { data?: unknown }).data
  // Nuxt's error route can hand the data over as a JSON string.
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data)
    } catch {
      return undefined
    }
  }
  if (!data || typeof data !== 'object') return undefined
  const key = (data as { messageKey?: unknown }).messageKey
  return typeof key === 'string' && key.startsWith('errors.') ? key : undefined
}

export interface AppErrorDescription {
  status: number | undefined
  title: string
  description: string
}

/**
 * What error.vue and the app.vue error boundary show: a title and a
 * translated description, from the page's message key when it set one on
 * purpose, otherwise from the status. A client-side navigation error (a 404
 * thrown in a page's setup) lands in the boundary, so both must agree.
 */
export function describeAppError(
  error: unknown,
  translate: (key: string) => string,
  hasKey: (key: string) => boolean,
  fallbackStatus?: number
): AppErrorDescription {
  const status = getErrorStatus(error) ?? fallbackStatus
  const pageKey = getErrorPageMessageKey(error)
  return {
    status,
    title: translate(status === 404 ? 'common.notFound' : 'common.error'),
    description:
      pageKey && hasKey(pageKey) ? translate(pageKey) : translate(getErrorDescriptionKey(status)),
  }
}
