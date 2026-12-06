import { defineEventHandler } from 'h3'
import { requireAuth } from '#server-utils/requireAuth'
import { assertSameOriginAdminMutationRequest } from '#server-utils/adminRequestProtection'

const ADMIN_API_PREFIX = '/api/admin'

// Mounted without a route (see nuxt.config.ts). Any route makes the check fail
// open: '/api/admin/**' never matches (h3 prefix-matches it literally), and
// '/api/admin' makes h3 strip the prefix from event.path, so the path check
// below never matches either. Matching here also keeps /api/administrators out.
function isAdminApiPath(path: string) {
  const pathname = path.split('?')[0] ?? ''
  return pathname === ADMIN_API_PREFIX || pathname.startsWith(`${ADMIN_API_PREFIX}/`)
}

export default defineEventHandler(async (event) => {
  if (!isAdminApiPath(event.path)) {
    return
  }

  if (event.method === 'OPTIONS') {
    return
  }

  assertSameOriginAdminMutationRequest(event)
  event.context.adminSession = await requireAuth(event)
})
