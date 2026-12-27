import { eq } from 'drizzle-orm'
import { db } from '#db'
import { adminAccess } from '#db/schema'
import {
  adminAccessPublicColumns,
  findAdminAccessUserIds,
  findUserIdsByGoogleSub,
} from './adminAccess'
import { apiError } from './apiErrors'
import { auth } from './auth'

/**
 * Signs a Google account out everywhere, through better-auth so its own
 * storage is the one cleared. Returns the users it had here: none when the
 * account never signed in.
 */
export async function closeSessionsByGoogleSub(googleSub: string) {
  const { internalAdapter } = await auth.$context
  const userIds = await findUserIdsByGoogleSub(googleSub)
  for (const userId of userIds) await internalAdapter.deleteUserSessions(userId)
  return userIds
}

/**
 * «Relink»: the account of this entry was deleted and created again in Google
 * under the same address, so it has a new `sub`. Drops the users the entry let
 * in, with their Google links and sessions (nothing else hangs from a user),
 * and unbinds the entry: the next verified sign-in with its address takes it.
 * Running it twice is harmless.
 */
export async function relinkAdminAccess(id: string) {
  const [entry] = await db.select().from(adminAccess).where(eq(adminAccess.id, id)).limit(1)
  if (!entry) throw apiError(404, 'accessNotFound')

  const { internalAdapter } = await auth.$context
  const userIds = await findAdminAccessUserIds(entry)
  for (const userId of userIds) await internalAdapter.deleteUser(userId)

  const [relinked] = await db
    .update(adminAccess)
    .set({ googleSub: null })
    .where(eq(adminAccess.id, id))
    .returning(adminAccessPublicColumns)
  if (!relinked) throw apiError(404, 'accessNotFound')

  return relinked
}
