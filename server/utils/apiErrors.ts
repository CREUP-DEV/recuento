import type { H3Event } from 'h3'
import { createError, readBody } from 'h3'
import type { z } from 'zod'
import { isApiErrorKey, type ApiErrorKey } from '~~/shared/constants/apiErrors'

export type ApiErrorParams = Record<string, string | number>

export interface ApiErrorOptions {
  /** Values for the placeholders of the translated message. */
  params?: ApiErrorParams
  /** Extra fields for the client, kept next to `messageKey`. */
  data?: Record<string, unknown>
}

/**
 * Builds an h3 error the client can translate: `data.messageKey` names the
 * message in `apiErrors.*` (i18n/locales/*.json). The message itself is the
 * key too: stable, language-neutral and readable in logs. User-facing text
 * never comes from the server.
 */
export function apiError(
  statusCode: number,
  messageKey: ApiErrorKey,
  options: ApiErrorOptions = {}
) {
  return createError({
    statusCode,
    message: messageKey,
    data: {
      ...options.data,
      messageKey,
      ...(options.params ? { params: options.params } : {}),
    },
  })
}

/**
 * Reads the JSON body and validates it. A failure answers 400 instead of the
 * 500 a ZodError thrown from a handler would become. Schema messages that are
 * API error keys (server/validation/*) reach the client as the messageKey.
 */
export async function readValidatedJsonBody<Schema extends z.ZodType>(
  event: H3Event,
  schema: Schema
): Promise<z.infer<Schema>> {
  const result = schema.safeParse(await readBody(event))
  if (result.success) return result.data

  const issueKey = result.error.issues.map((issue) => issue.message).find(isApiErrorKey)
  throw apiError(400, issueKey ?? 'invalidRequestBody', {
    data: { fields: [...new Set(result.error.issues.map((issue) => issue.path.join('.')))] },
  })
}
