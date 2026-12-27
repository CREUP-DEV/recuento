import type { BetterAuthOptions } from 'better-auth'
import {
  GOOGLE_PROVIDER_ID,
  checkAdminIdentity,
  holderHasAdminAccess,
  isEnvAdminEmail,
  loadAdminIdentity,
  normalizeAdminEmail,
  unbindAdminAccessEmail,
} from './adminAccess'
import { logWarn } from './logger'

type ValidateUserInfo = NonNullable<NonNullable<BetterAuthOptions['user']>['validateUserInfo']>
type InternalAdapter = Parameters<ValidateUserInfo>[1]['context']['internalAdapter']

/** Refusal codes: they reach the login page as `?error=<code>`. */
export const SIGN_IN_ERRORS = {
  accessRequired: 'admin_access_required',
  identityConflict: 'identity_conflict',
} as const

/**
 * Whoever holds `email` here with another Google account, or null. Google
 * gives an address to one account at a time, so that holder was renamed or
 * deleted there.
 */
async function findOtherHolder(
  adapter: InternalAdapter,
  email: string,
  account: { googleSub: string; userId: string | undefined }
) {
  const holder = await adapter.findUserByEmail(email, { includeAccounts: true })
  if (!holder) return null

  const otherLinks = holder.accounts.filter(
    (link) => link.providerId === GOOGLE_PROVIDER_ID && link.accountId !== account.googleSub
  )
  const sameUser = holder.user.id === account.userId
  if (sameUser && otherLinks.length === 0) return null
  return { userId: holder.user.id, sameUser, otherLinks }
}

/** Takes the address from its old Google account. Nothing hangs from a user here. */
async function releaseHolder(
  adapter: InternalAdapter,
  holder: NonNullable<Awaited<ReturnType<typeof findOtherHolder>>>
) {
  if (!holder.sameUser) return adapter.deleteUser(holder.userId)
  // better-auth is about to join the new account to this very user.
  for (const link of holder.otherLinks) await adapter.deleteAccount(link.id)
  await adapter.deleteUserSessions(holder.userId)
}

/**
 * better-auth's `user.validateUserInfo`: runs before a Google account creates,
 * joins or returns to a user, with what Google says now. An account is known by
 * its `sub`, never by its address:
 * - another account holding the address is a conflict (`identity_conflict`):
 *   «Relink» in Accesos settles it. Never joined to that user, or a reused
 *   address would inherit its access;
 * - an ADMIN_EMAILS address is an exception. It is the reserve way in, so
 *   recreating it in Google must not lock everybody out: the old account is
 *   released and the new one goes on;
 * - so is a holder that lost its access, when the account signing in has its
 *   own: no entry is left to press «Relink» on;
 * - then the account needs access (checkAdminIdentity).
 * An address Google has not verified proves nothing and is refused.
 * better-auth refuses the sign-in too when this throws.
 */
export const validateGoogleIdentity: ValidateUserInfo = async ({ user, source }, { context }) => {
  if (source.oauth?.providerId !== GOOGLE_PROVIDER_ID) return

  const googleSub = source.oauth.profile?.sub
  if (typeof googleSub !== 'string' || !googleSub || !user.email || user.emailVerified !== true) {
    return { error: SIGN_IN_ERRORS.accessRequired }
  }
  const email = normalizeAdminEmail(user.email)
  const adapter = context.internalAdapter

  if (source.action === 'sign-in' && user.id) {
    // Renamed in Google before its entry was ever bound: the address stored
    // here still names the entry, so bind that one first.
    const stored = await loadAdminIdentity(user.id)
    if (stored) await checkAdminIdentity(stored)
  }

  const holder = await findOtherHolder(adapter, email, { googleSub, userId: user.id })
  if (holder && isEnvAdminEmail(email)) {
    logWarn('auth.identity', { reason: 'reserve admin relinked', userId: holder.userId })
    await releaseHolder(adapter, holder)
    await unbindAdminAccessEmail(email)
  } else if (holder) {
    const googleSubs = holder.otherLinks.map((link) => link.accountId)
    const settled =
      !(await holderHasAdminAccess({ email, googleSubs })) &&
      (await checkAdminIdentity({ email, googleSub })) === 'granted'
    if (!settled) {
      logWarn('auth.identity', { reason: 'identity conflict', userId: holder.userId })
      return { error: SIGN_IN_ERRORS.identityConflict }
    }
    logWarn('auth.identity', { reason: 'user without access removed', userId: holder.userId })
    await releaseHolder(adapter, holder)
  }

  const check = await checkAdminIdentity({ email, googleSub })
  if (check === 'granted') return
  return {
    error: check === 'conflict' ? SIGN_IN_ERRORS.identityConflict : SIGN_IN_ERRORS.accessRequired,
  }
}
