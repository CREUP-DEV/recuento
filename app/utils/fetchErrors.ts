/**
 * Whether a failed load means the resource does not exist (404). Any other
 * failure (network, 5xx, timeout) deserves an error state with a retry, not a
 * "not found" page.
 */
export function isNotFoundFetchError(error: unknown) {
  if (typeof error !== 'object' || error === null) return false
  const { statusCode, status } = error as { statusCode?: unknown; status?: unknown }
  return (statusCode ?? status) === 404
}
