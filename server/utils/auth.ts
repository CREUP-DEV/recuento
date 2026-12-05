import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError } from 'better-auth/api'
import { eq } from 'drizzle-orm'
import { getOptionalConfigUrl, requireConfigString } from '~~/shared/utils/config'
import { db } from '../db'
import { users, sessions, accounts, verifications } from '../db/schema'
import { isAdminEmailAuthorized, normalizeAdminEmail } from './adminAccess'

// Becomes the `?error=admin_access_required` code on the login page.
const ADMIN_ACCESS_REQUIRED = 'admin access required'

async function isAllowedToSignIn(email: string | null | undefined) {
  const normalizedEmail = email ? normalizeAdminEmail(email) : ''
  return Boolean(normalizedEmail) && (await isAdminEmailAuthorized(normalizedEmail))
}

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
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 7, // 7 days
    updateAge: 60 * 60 * 24, // 1 day
    cookieCache: {
      enabled: true,
      maxAge: 60, // 1 minute — keeps revocation effective during live voting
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
  // Only admins may sign in at all. better-auth has no `callbacks.signIn`
  // (that is a NextAuth option): the gate lives in the database hooks.
  // - user.create.before keeps non-admin Google accounts from leaving a user
  //   row behind; the OAuth callback redirects with `?error=admin_access_required`.
  // - session.create.before also refuses returning users whose access was
  //   revoked; returning `false` aborts the session, and the OAuth callback
  //   redirects with `?error=unable_to_create_session`.
  // requireAuth still re-checks the allowlist on every admin request.
  databaseHooks: {
    user: {
      create: {
        before: async (user) => {
          if (!(await isAllowedToSignIn(user.email))) {
            throw new APIError('FORBIDDEN', { message: ADMIN_ACCESS_REQUIRED })
          }
        },
      },
    },
    session: {
      create: {
        before: async (session) => {
          const [user] = await db
            .select({ email: users.email })
            .from(users)
            .where(eq(users.id, session.userId))
            .limit(1)

          if (!(await isAllowedToSignIn(user?.email))) {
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
