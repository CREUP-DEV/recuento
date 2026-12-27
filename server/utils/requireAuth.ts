import type { H3Event } from 'h3'
import { auth } from './auth'
import { isAdminIdentityAuthorized, loadAdminIdentity } from './adminAccess'
import { apiError } from './apiErrors'

export type AdminSession = Awaited<ReturnType<typeof auth.api.getSession>>

export async function requireAuth(event: H3Event) {
  if (event.context.adminSession) {
    return event.context.adminSession
  }

  // The cookie cache would keep a closed session alive for a minute.
  // `disableRefresh`: the browser's own get-session extends it, since nobody
  // would forward the Set-Cookie of a refresh made here.
  const session = await auth.api.getSession({
    headers: event.headers,
    query: { disableCookieCache: true, disableRefresh: true },
  })

  if (!session) {
    throw apiError(401, 'unauthorized')
  }

  const identity = await loadAdminIdentity(session.user.id)
  if (!identity || !(await isAdminIdentityAuthorized(identity))) {
    throw apiError(403, 'forbidden')
  }

  event.context.adminSession = session

  return session
}
