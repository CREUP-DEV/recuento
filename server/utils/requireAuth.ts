import type { H3Event } from 'h3'
import { auth } from './auth'
import { isAdminEmailAuthorized, normalizeAdminEmail } from './adminAccess'
import { apiError } from './apiErrors'

export type AdminSession = Awaited<ReturnType<typeof auth.api.getSession>>

export async function requireAuth(event: H3Event) {
  if (event.context.adminSession) {
    return event.context.adminSession
  }

  const session = await auth.api.getSession({
    headers: event.headers,
  })

  if (!session) {
    throw apiError(401, 'unauthorized')
  }

  const normalizedEmail = session.user.email ? normalizeAdminEmail(session.user.email) : ''
  if (!normalizedEmail || !(await isAdminEmailAuthorized(normalizedEmail))) {
    throw apiError(403, 'forbidden')
  }

  event.context.adminSession = session

  return session
}
