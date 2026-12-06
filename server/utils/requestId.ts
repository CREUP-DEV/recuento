import { randomUUID } from 'node:crypto'

// A client-supplied id is logged and echoed back, so only short ids made of
// safe characters (a UUID fits) are kept; anything else gets a fresh one.
const REQUEST_ID_RE = /^[A-Za-z0-9-]{8,64}$/

export function resolveRequestId(header: string | undefined | null): string {
  const candidate = header?.trim()
  return candidate && REQUEST_ID_RE.test(candidate) ? candidate : randomUUID()
}
