import { createHash, timingSafeEqual } from 'node:crypto'
import { createError, getRequestHeader, type H3Event } from 'h3'

/** `openssl rand -base64 32` gives 44 characters; anything shorter is a mistake. */
const MIN_TOKEN_LENGTH = 32

const digest = (value: string) => createHash('sha256').update(value).digest()

/**
 * Lets through only the service that holds `SESSION_REVOKE_TOKEN`, sent as
 * `Authorization: Bearer <token>`. Digests are compared, so neither the time
 * nor the length tells anything about the token. Closed (503) while the
 * variable is unset or too short. No UI shows these errors.
 */
export function assertServiceToken(event: H3Event) {
  const expected = process.env.SESSION_REVOKE_TOKEN?.trim() ?? ''
  if (expected.length < MIN_TOKEN_LENGTH) {
    throw createError({ statusCode: 503, message: 'Service token not configured' })
  }

  const given = /^Bearer (.+)$/.exec(getRequestHeader(event, 'authorization') ?? '')?.[1] ?? ''
  if (!timingSafeEqual(digest(given), digest(expected))) {
    throw createError({ statusCode: 401, message: 'Unauthorized' })
  }
}
