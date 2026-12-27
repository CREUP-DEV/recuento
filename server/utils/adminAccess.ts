import { logError } from './logger'
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm'
import { db } from '#db'
import { accounts, adminAccess, sessions, users } from '#db/schema'
import { apiError } from './apiErrors'
import { isUniqueViolation } from './dbErrors'

export const GOOGLE_PROVIDER_ID = 'google'

export interface AdminAccessListItem {
  id: string
  databaseId: string | null
  email: string
  name: string | null
  image: string | null
  active: boolean
  protectedByEnv: boolean
  /** Tied to a Google account: a recreated one needs «Relink» to come back. */
  linked: boolean
  source: 'env' | 'database' | 'both'
  lastAccessAt: Date | null
  createdAt: Date | null
}

export function normalizeAdminEmail(email: string) {
  return email.trim().toLowerCase()
}

const ADMIN_EMAIL_CACHE_TTL_MS = 60_000

let cachedEnvAdminEmails: string[] | null = null
let cachedEnvAdminEmailsExpiresAt = 0

export function getEnvAdminEmails() {
  if (cachedEnvAdminEmails !== null && Date.now() < cachedEnvAdminEmailsExpiresAt) {
    return cachedEnvAdminEmails
  }

  const rawEmails = process.env.ADMIN_EMAILS

  if (!rawEmails || rawEmails.trim() === '') {
    logError('adminAccess.env', new Error('Missing ADMIN_EMAILS configuration'), {
      message:
        'ADMIN_EMAILS env var is not set, no users can authenticate. Set ADMIN_EMAILS=user@example.com in .env and restart.',
    })
    cachedEnvAdminEmails = []
    cachedEnvAdminEmailsExpiresAt = Date.now() + ADMIN_EMAIL_CACHE_TTL_MS
    return cachedEnvAdminEmails
  }

  cachedEnvAdminEmails = Array.from(
    new Set(
      rawEmails
        .split(/[,\s]+/)
        .map((email) => normalizeAdminEmail(email))
        .filter(Boolean)
    )
  )
  cachedEnvAdminEmailsExpiresAt = Date.now() + ADMIN_EMAIL_CACHE_TTL_MS

  return cachedEnvAdminEmails
}

export function clearEnvAdminEmailsCache() {
  cachedEnvAdminEmails = null
  cachedEnvAdminEmailsExpiresAt = 0
}

export function isEnvAdminEmail(email: string) {
  return getEnvAdminEmails().includes(normalizeAdminEmail(email))
}

/** Who is asking: the address Google gives now and the account behind it. */
export interface AdminIdentity {
  email: string
  /** Google's `sub`: it survives a rename and a reused address never repeats it. */
  googleSub: string | null
}

/**
 * - `granted`: may enter the panel;
 * - `denied`: no active entry;
 * - `conflict`: the entry of that address belongs to another Google account.
 */
export type AdminIdentityCheck = 'granted' | 'denied' | 'conflict'

const accessIdentityColumns = {
  id: adminAccess.id,
  email: adminAccess.email,
  googleSub: adminAccess.googleSub,
  active: adminAccess.active,
}

/** An entry as the API and the audit log show it: without the Google id. */
export const adminAccessPublicColumns = {
  id: adminAccess.id,
  email: adminAccess.email,
  active: adminAccess.active,
  createdAt: adminAccess.createdAt,
  updatedAt: adminAccess.updatedAt,
}

/**
 * Ties an unbound active entry to a Google account. Of two simultaneous
 * sign-ins only the first UPDATE finds `google_sub` empty; the other one reads
 * who won. An inactive entry still holding the account lets go of it.
 */
async function bindAdminAccess(id: string, googleSub: string): Promise<AdminIdentityCheck> {
  return db.transaction(async (tx) => {
    await tx
      .update(adminAccess)
      .set({ googleSub: null })
      .where(and(eq(adminAccess.googleSub, googleSub), eq(adminAccess.active, false)))

    const [bound] = await tx
      .update(adminAccess)
      .set({ googleSub })
      .where(
        and(eq(adminAccess.id, id), eq(adminAccess.active, true), isNull(adminAccess.googleSub))
      )
      .returning({ id: adminAccess.id })
    if (bound) return 'granted'

    const [current] = await tx
      .select(accessIdentityColumns)
      .from(adminAccess)
      .where(eq(adminAccess.id, id))
      .limit(1)
    if (!current?.active) return 'denied'
    return current.googleSub === googleSub ? 'granted' : 'conflict'
  })
}

/** A renamed account: the entry shows the address it has now. */
async function followRenamedAccount(id: string, googleSub: string, email: string) {
  try {
    await db
      .update(adminAccess)
      .set({ email })
      .where(and(eq(adminAccess.id, id), eq(adminAccess.googleSub, googleSub)))
  } catch (error) {
    // Another entry took the address meanwhile. It is only a label here.
    if (!isUniqueViolation(error, 'idx_admin_access_email_unique')) throw error
  }
}

/**
 * A renamed account whose new address already had an entry of its own, not
 * bound yet: both become that one. Two active entries for one account would
 * leave it in after closing the one the list shows with its name.
 */
async function mergeAdminAccess(
  ownId: string,
  currentId: string,
  googleSub: string
): Promise<AdminIdentityCheck> {
  return db.transaction(async (tx) => {
    const rows = await tx
      .select(accessIdentityColumns)
      .from(adminAccess)
      .where(inArray(adminAccess.id, [ownId, currentId]))
      .orderBy(adminAccess.id)
      .for('update')
    const own = rows.find((row) => row.id === ownId && row.googleSub === googleSub)
    const current = rows.find((row) => row.id === currentId)

    if (current && !current.active) return 'denied'
    // Merged by a simultaneous request.
    if (current?.googleSub === googleSub) return 'granted'
    if (!own?.active) return 'denied'
    // Deleted or bound to somebody else meanwhile: the account keeps its own.
    if (!current || current.googleSub !== null) return 'granted'

    await tx.delete(adminAccess).where(eq(adminAccess.id, ownId))
    await tx.update(adminAccess).set({ googleSub }).where(eq(adminAccess.id, currentId))
    return 'granted'
  })
}

/**
 * Whether a Google account may enter the panel, in this order:
 * 1. its address is in ADMIN_EMAILS (the reserve way in);
 * 2. an active entry is bound to the account, whatever address it had. An
 *    unbound entry of its current address decides too: inactive, it refuses;
 *    active, the two become one;
 * 3. an active entry has its address and is not bound yet: it binds now.
 * An entry bound to another account never grants by address, so a reused
 * address inherits nothing.
 */
export async function checkAdminIdentity(identity: AdminIdentity): Promise<AdminIdentityCheck> {
  const email = normalizeAdminEmail(identity.email)
  const { googleSub } = identity

  if (!email) return 'denied'
  if (isEnvAdminEmail(email)) return 'granted'
  if (!googleSub) return 'denied'

  const entries = await db
    .select(accessIdentityColumns)
    .from(adminAccess)
    .where(or(eq(adminAccess.googleSub, googleSub), eq(adminAccess.email, email)))

  const byEmail = entries.find((entry) => entry.email === email)
  const own = entries.find((entry) => entry.googleSub === googleSub && entry.active)
  if (own) {
    if (byEmail && byEmail.googleSub === null) {
      return byEmail.active ? mergeAdminAccess(own.id, byEmail.id, googleSub) : 'denied'
    }
    if (!byEmail) await followRenamedAccount(own.id, googleSub, email)
    return 'granted'
  }

  if (!byEmail?.active) return 'denied'
  if (byEmail.googleSub !== null) return 'conflict'
  return bindAdminAccess(byEmail.id, googleSub)
}

/**
 * Whether an active entry still lets in the user that holds an address: the
 * entry of that address, unless another account has it, or one bound to any of
 * the user's Google accounts.
 */
export async function holderHasAdminAccess(holder: { email: string; googleSubs: string[] }) {
  const email = normalizeAdminEmail(holder.email)
  if (isEnvAdminEmail(email)) return true

  const [entry] = await db
    .select({ id: adminAccess.id })
    .from(adminAccess)
    .where(
      and(
        eq(adminAccess.active, true),
        or(
          inArray(adminAccess.googleSub, holder.googleSubs),
          and(eq(adminAccess.email, email), isNull(adminAccess.googleSub))
        )
      )
    )
    .limit(1)
  return Boolean(entry)
}

export async function isAdminIdentityAuthorized(identity: AdminIdentity) {
  return (await checkAdminIdentity(identity)) === 'granted'
}

/**
 * The identity of a signed-in user, read from the database: the session cookie
 * may still carry the address from before a rename. Null when the user is gone.
 * A user joined to two Google accounts (an address reused before entries were
 * bound) has no single identity: it gets no `sub`, and «Relink» clears it.
 */
export async function loadAdminIdentity(userId: string): Promise<AdminIdentity | null> {
  const rows = await db
    .select({ email: users.email, googleSub: accounts.accountId })
    .from(users)
    .leftJoin(
      accounts,
      and(eq(accounts.userId, users.id), eq(accounts.providerId, GOOGLE_PROVIDER_ID))
    )
    .where(eq(users.id, userId))

  const [first] = rows
  if (!first) return null
  return { email: first.email, googleSub: rows.length === 1 ? first.googleSub : null }
}

/**
 * The users an entry lets in: the one of the bound account and the one that
 * holds the address, which may be two after a rename.
 */
export async function findAdminAccessUserIds(entry: { email: string; googleSub: string | null }) {
  const byAddress = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(sql<string>`lower(${users.email})`, normalizeAdminEmail(entry.email)))
  const byAccount = entry.googleSub ? await findUserIdsByGoogleSub(entry.googleSub) : []

  return [...new Set([...byAddress.map((user) => user.id), ...byAccount])]
}

/** Forgets which Google account the entry of an address belongs to. */
export async function unbindAdminAccessEmail(email: string) {
  await db
    .update(adminAccess)
    .set({ googleSub: null })
    .where(eq(adminAccess.email, normalizeAdminEmail(email)))
}

export async function findUserIdsByGoogleSub(googleSub: string) {
  const rows = await db
    .select({ userId: accounts.userId })
    .from(accounts)
    .where(and(eq(accounts.providerId, GOOGLE_PROVIDER_ID), eq(accounts.accountId, googleSub)))

  return rows.map((row) => row.userId)
}

function normalizeTimestamp(value: Date | string | null | undefined) {
  if (!value) return null
  const parsed = value instanceof Date ? value : new Date(value)
  return Number.isNaN(parsed.getTime()) ? null : parsed
}

type AdminAccessTx = Pick<typeof db, 'select' | 'delete' | 'update'>

async function countActiveDatabaseAdmins(tx: AdminAccessTx) {
  const rows = await tx
    .select({ id: adminAccess.id })
    .from(adminAccess)
    .where(eq(adminAccess.active, true))
    .for('update')

  return rows.length
}

export async function getAdminAccessForUpdate(tx: AdminAccessTx, id: string) {
  const [entry] = await tx
    .select(adminAccessPublicColumns)
    .from(adminAccess)
    .where(eq(adminAccess.id, id))
    .for('update')
    .limit(1)

  return entry ?? null
}

export async function assertAdminAccessCanBeRevoked(
  tx: AdminAccessTx,
  entry: { email: string; active: boolean }
) {
  const normalizedEmail = normalizeAdminEmail(entry.email)

  if (isEnvAdminEmail(normalizedEmail)) {
    throw apiError(400, 'adminAccessEnvProtected')
  }

  if (!entry.active || getEnvAdminEmails().length > 0) {
    return
  }

  const activeDbAdminCount = await countActiveDatabaseAdmins(tx)
  if (activeDbAdminCount <= 1) {
    throw apiError(400, 'adminAccessLastActive')
  }
}

export async function listAdminAccess() {
  const envEmails = getEnvAdminEmails()
  const dbEntries = await db.select().from(adminAccess).orderBy(desc(adminAccess.createdAt))
  const allEmails = Array.from(
    new Set([...envEmails, ...dbEntries.map((entry) => normalizeAdminEmail(entry.email))])
  )

  const userRows = allEmails.length
    ? await db
        .select({
          id: users.id,
          normalizedEmail: sql<string>`lower(${users.email})`,
          email: users.email,
          name: users.name,
          image: users.image,
        })
        .from(users)
        .where(inArray(sql<string>`lower(${users.email})`, allEmails))
    : []

  const sessionRows = userRows.length
    ? await db
        .select({
          userId: sessions.userId,
          lastAccessAt: sql<Date | null>`max(${sessions.updatedAt})`,
        })
        .from(sessions)
        .where(
          inArray(
            sessions.userId,
            userRows.map((user) => user.id)
          )
        )
        .groupBy(sessions.userId)
    : []

  const accountRows = userRows.length
    ? await db
        .select({
          userId: accounts.userId,
          lastAccessAt: sql<Date | null>`max(${accounts.updatedAt})`,
        })
        .from(accounts)
        .where(
          inArray(
            accounts.userId,
            userRows.map((user) => user.id)
          )
        )
        .groupBy(accounts.userId)
    : []

  const userByEmail = new Map(userRows.map((user) => [user.normalizedEmail, user]))
  const lastAccessByUserId = new Map<string, Date | null>(
    sessionRows.map((session) => [session.userId, normalizeTimestamp(session.lastAccessAt)])
  )

  for (const account of accountRows) {
    const accountLastAccess = normalizeTimestamp(account.lastAccessAt)
    if (!accountLastAccess) continue

    const currentLastAccess = lastAccessByUserId.get(account.userId)
    if (!currentLastAccess || accountLastAccess.getTime() > currentLastAccess.getTime()) {
      lastAccessByUserId.set(account.userId, accountLastAccess)
    }
  }

  const dbEntryByEmail = new Map(
    dbEntries.map((entry) => [normalizeAdminEmail(entry.email), entry])
  )

  const items: AdminAccessListItem[] = allEmails
    .map((email) => {
      const dbEntry = dbEntryByEmail.get(email) ?? null
      const user = userByEmail.get(email) ?? null
      const protectedByEnv = envEmails.includes(email)
      const source: AdminAccessListItem['source'] =
        protectedByEnv && dbEntry ? 'both' : protectedByEnv ? 'env' : 'database'

      return {
        id: dbEntry?.id ?? `env:${email}`,
        databaseId: dbEntry?.id ?? null,
        email,
        name: user?.name ?? null,
        image: user?.image ?? null,
        active: protectedByEnv || dbEntry?.active === true,
        protectedByEnv,
        linked: Boolean(dbEntry?.googleSub || user),
        source,
        lastAccessAt: normalizeTimestamp(user ? (lastAccessByUserId.get(user.id) ?? null) : null),
        createdAt: normalizeTimestamp(dbEntry?.createdAt),
      }
    })
    .sort((left, right) => {
      if (left.protectedByEnv !== right.protectedByEnv) {
        return left.protectedByEnv ? -1 : 1
      }

      const rightLastAccess = right.lastAccessAt?.getTime() ?? 0
      const leftLastAccess = left.lastAccessAt?.getTime() ?? 0
      if (leftLastAccess !== rightLastAccess) {
        return rightLastAccess - leftLastAccess
      }

      return left.email.localeCompare(right.email, 'es')
    })

  return {
    items,
    summary: {
      total: items.length,
      active: items.filter((item) => item.active).length,
      env: items.filter((item) => item.protectedByEnv).length,
    },
  }
}
