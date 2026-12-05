import { isApiErrorKey, type ApiErrorKey } from '~~/shared/constants/apiErrors'

export interface ApiErrorDetails {
  statusCode: number | null
  messageKey: ApiErrorKey | null
  params: Record<string, string | number>
  /** Everything the server put in `data`, for extra fields such as `openEventId`. */
  data: Record<string, unknown>
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null
}

/**
 * Reads what server/utils/apiErrors.ts sent. A `$fetch` error carries the
 * response body in `error.data`; the h3 error's own `data` sits inside it.
 */
export function getApiErrorDetails(error: unknown): ApiErrorDetails {
  const fetchError = asRecord(error)
  const body = asRecord(fetchError?.data)
  const data = asRecord(body?.data) ?? {}
  const statusCode = fetchError?.statusCode ?? body?.statusCode
  const params = asRecord(data.params) ?? {}

  return {
    statusCode: typeof statusCode === 'number' ? statusCode : null,
    messageKey: isApiErrorKey(data.messageKey) ? data.messageKey : null,
    params: Object.fromEntries(
      Object.entries(params).filter(
        (entry): entry is [string, string | number] =>
          typeof entry[1] === 'string' || typeof entry[1] === 'number'
      )
    ),
    data,
  }
}

/**
 * Translates API errors on the client. The server only sends a stable key
 * (`data.messageKey`); the text lives in `apiErrors.*` in i18n/locales/*.json.
 */
export function useApiErrorMessage() {
  const { t, te } = useI18n()

  /** The translated reason the server gave, or undefined if it gave none. */
  function getApiErrorDescription(error: unknown): string | undefined {
    const { messageKey, params } = getApiErrorDetails(error)
    if (!messageKey || !te(`apiErrors.${messageKey}`)) return undefined
    return t(`apiErrors.${messageKey}`, params)
  }

  /** The translated reason the server gave, or `fallback`. */
  function getApiErrorMessage(error: unknown, fallback: string): string {
    return getApiErrorDescription(error) ?? fallback
  }

  return { getApiErrorMessage, getApiErrorDescription }
}
