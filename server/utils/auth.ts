import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { getOptionalConfigUrl, requireConfigString } from '~~/shared/utils/config'
import { db } from '#db'
import { users, sessions, accounts, verifications } from '#db/schema'
import { isAdminIdentityAuthorized, loadAdminIdentity } from './adminAccess'
import { validateGoogleIdentity } from './googleIdentity'

function getAuthBaseUrl() {
  return (
    getOptionalConfigUrl(process.env.BETTER_AUTH_URL, 'BETTER_AUTH_URL') ||
    getOptionalConfigUrl(process.env.NUXT_SITE_URL, 'NUXT_SITE_URL') ||
    getOptionalConfigUrl(process.env.SITE_URL, 'SITE_URL') ||
    undefined
  )
}

function getTrustedOrigins() {
  const origin = getAuthBaseUrl()
  return origin ? [origin] : []
}

export const auth = betterAuth({
  baseURL: getAuthBaseUrl(),
  secret: requireConfigString(process.env.APP_SECRET, 'APP_SECRET'),
  database: drizzleAdapter(db, {
    provider: 'pg',
    schema: {
      user: users,
      session: sessions,
      account: accounts,
      verification: verifications,
    },
  }),
  account: {
    encryptOAuthTokens: true,
  },
  emailAndPassword: {
    enabled: false,
  },
  rateLimit: {
    enabled: true,
    window: 60,
    max: 100,
    customRules: {
      '/sign-in/social': {
        window: 60,
        max: 20,
      },
      '/callback/*': {
        window: 60,
        max: 20,
      },
      // Every page load (and window focus) asks for the session, and a whole
      // assembly room shares one IP: a per-IP limit here would blank the
      // session for viewers and the Mesa alike. It only reads.
      '/get-session': false,
    },
  },
  socialProviders: {
    google: {
      clientId: requireConfigString(process.env.GOOGLE_CLIENT_ID, 'GOOGLE_CLIENT_ID'),
      clientSecret: requireConfigString(process.env.GOOGLE_CLIENT_SECRET, 'GOOGLE_CLIENT_SECRET'),
      // Each sign-in refreshes the name, the photo and the address, so an
      // account renamed in Google shows its new one. Safe only because access
      // follows the `sub` (validateGoogleIdentity).
      overrideUserInfoOnSignIn: true,
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    updateAge: 60 * 60 * 24, // 1 day
    cookieCache: {
      enabled: true,
      maxAge: 60, // 1 minute, for the browser's own get-session; requireAuth skips it
    },
  },
  advanced: {
    cookies: {
      session_token: {
        attributes: {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax' as const,
          path: '/',
        },
      },
    },
  },
  // Only admins may sign in at all, and an account is its Google `sub`.
  // - user.validateUserInfo runs before a user is created, joined or returned
  //   to: it refuses with `?error=identity_conflict` an address that belongs
  //   to another Google account, and with `?error=admin_access_required` an
  //   account without access, which so leaves no user row behind.
  // - session.create.before checks again what was stored; returning `false`
  //   aborts the session (`?error=unable_to_create_session`).
  // requireAuth still re-checks access on every admin request.
  user: {
    validateUserInfo: validateGoogleIdentity,
  },
  databaseHooks: {
    session: {
      create: {
        before: async (session) => {
          const identity = await loadAdminIdentity(session.userId)
          if (!identity || !(await isAdminIdentityAuthorized(identity))) {
            return false
          }
        },
      },
    },
  },
  // Failed sign-ins land on the login page with `?error=<code>`.
  onAPIError: {
    errorURL: '/admin/login',
  },
  // The account self-service endpoints have no use here: admin identity comes
  // from Google and the allowlist.
  disabledPaths: [
    '/update-user',
    '/change-email',
    '/change-password',
    '/delete-user',
    '/delete-user/callback',
    '/update-session',
  ],
  trustedOrigins: getTrustedOrigins(),
})

export type Session = typeof auth.$Infer.Session
