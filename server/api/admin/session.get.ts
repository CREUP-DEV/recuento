import { defineEventHandler, setHeader } from 'h3'
import { requireAuth } from '#server-utils/requireAuth'
import { isEnvAdminEmail, normalizeAdminEmail } from '#server-utils/adminAccess'

export default defineEventHandler(async (event) => {
  const session = await requireAuth(event)
  setHeader(event, 'cache-control', 'no-store')

  // Deliberately not wrapped in { data }: app/middleware/admin-auth.global.ts
  // reads this bare shape (AdminSessionResponse in shared/types/api.ts).
  return {
    authenticated: true,
    envAdmin: session.user.email ? isEnvAdminEmail(normalizeAdminEmail(session.user.email)) : false,
  }
})
