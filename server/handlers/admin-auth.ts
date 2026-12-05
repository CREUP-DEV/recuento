import { defineEventHandler } from 'h3'
import { requireAuth } from '../utils/requireAuth'
import { assertSameOriginAdminMutationRequest } from '../utils/adminRequestProtection'

const ADMIN_API_PREFIX = '/api/admin'

// Mounted without a route (see nuxt.config.ts): a route makes h3 strip the
// prefix from event.path, and an error thrown here would then not be
// recognised as an /api/ error and get an HTML error page instead of JSON.
// Matching here also keeps paths such as /api/administrators out.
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
