import { eq } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { defineEventHandler } from 'h3'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { signInWithGoogle } from '../helpers/googleSignIn'
import { runHandler } from '../helpers/h3'

// The whole sign-in on a real PostgreSQL: better-auth's callback, its adapter
// and our entries. Only Google is faked. Runs when TEST_DATABASE_URL names an
// empty throwaway database (its name must hold "test"); skipped otherwise.
const url = process.env.TEST_DATABASE_URL ?? ''
const enabled = url !== '' && new URL(url).pathname.includes('test')

const TOKEN = 'service-token-service-token-service-token'
const RESERVE = 'reserve@example.com'

describe.skipIf(!enabled)('Google identity on PostgreSQL', () => {
  let db: (typeof import('~~/server/db'))['db']
  let pool: (typeof import('~~/server/db'))['databasePool']
  let schema: typeof import('~~/server/db/schema')
  let auth: (typeof import('~~/server/utils/auth'))['auth']
  let requireAuth: (typeof import('~~/server/utils/requireAuth'))['requireAuth']
  let relinkAdminAccess: (typeof import('~~/server/utils/accountSessions'))['relinkAdminAccess']
  let revoke: (typeof import('~~/server/api/internal/sessions/revoke.post'))['default']

  beforeAll(async () => {
    process.env.DATABASE_URL = url
    process.env.APP_SECRET = 'test-secret-test-secret-test-secret'
    process.env.GOOGLE_CLIENT_ID = 'client-id'
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret'
    process.env.BETTER_AUTH_URL = 'http://localhost:3000'
    process.env.ADMIN_EMAILS = RESERVE
    ;({ db, databasePool: pool } = await import('~~/server/db'))
    schema = await import('~~/server/db/schema')
    ;({ auth } = await import('~~/server/utils/auth'))
    ;({ requireAuth } = await import('~~/server/utils/requireAuth'))
    ;({ relinkAdminAccess } = await import('~~/server/utils/accountSessions'))
    revoke = (await import('~~/server/api/internal/sessions/revoke.post')).default
    await migrate(db as never, { migrationsFolder: 'drizzle' })
  })

  afterAll(async () => {
    await pool.end()
  })

  beforeEach(async () => {
    await db.delete(schema.users)
    await db.delete(schema.adminAccess)
    await db.delete(schema.auditLog)
  })

  const grant = async (email: string) => {
    const [row] = await db.insert(schema.adminAccess).values({ email }).returning()
    return row!
  }
  const entries = () => db.select().from(schema.adminAccess)
  const allUsers = () => db.select().from(schema.users)
  const signIn = (sub: string, email: string, name?: string) =>
    signInWithGoogle(auth, { sub, email, name })
  const statusWith = async (cookie: string | null) => {
    const handler = defineEventHandler(async (event) => {
      await requireAuth(event)
      return { ok: true }
    })
    return (await runHandler(handler, { headers: { cookie: cookie ?? '' } })).status
  }
  const callRevoke = (sub: string) =>
    runHandler(revoke, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: { google_sub: sub },
    })

  it('binds an entry at the first sign-in and refuses strangers without a trace', async () => {
    await grant('council@example.com')
    const { cookie } = await signIn('100', 'Council@Example.com')
    expect(await statusWith(cookie)).toBe(200)
    expect(await entries()).toMatchObject([{ email: 'council@example.com', googleSub: '100' }])

    expect((await signIn('999', 'stranger@example.com')).error).toBe('admin_access_required')
    expect(await allUsers()).toHaveLength(1)
  })

  it('lets a renamed account in, with its new address and name', async () => {
    await grant('old@example.com')
    await signIn('100', 'old@example.com', 'Old name')
    const { error, cookie } = await signIn('100', 'new@example.com', 'New name')
    expect(error).toBeNull()
    expect(await statusWith(cookie)).toBe(200)
    expect(await entries()).toMatchObject([{ email: 'new@example.com', googleSub: '100' }])
    expect(await allUsers()).toMatchObject([{ email: 'new@example.com', name: 'New name' }])
  })

  it('lets in an account renamed before its entry was ever bound', async () => {
    const entry = await grant('old@example.com')
    await signIn('100', 'old@example.com')
    await db
      .update(schema.adminAccess)
      .set({ googleSub: null })
      .where(eq(schema.adminAccess.id, entry.id))
    expect((await signIn('100', 'new@example.com')).error).toBeNull()
    expect(await entries()).toMatchObject([{ email: 'new@example.com', googleSub: '100' }])
  })

  it('refuses a recreated account until its entry is relinked', async () => {
    const entry = await grant('council@example.com')
    const old = await signIn('100', 'council@example.com')
    expect((await signIn('200', 'council@example.com')).error).toBe('identity_conflict')
    expect(await db.select().from(schema.accounts)).toHaveLength(1)

    const relinked = await relinkAdminAccess(entry.id)
    expect(relinked).not.toHaveProperty('googleSub')
    expect(await statusWith(old.cookie)).toBe(401)

    const fresh = await signIn('200', 'council@example.com')
    expect(await statusWith(fresh.cookie)).toBe(200)
    expect(await entries()).toMatchObject([{ googleSub: '200' }])
    // The old account no longer gets in with the address it lost.
    expect((await signIn('100', 'council@example.com')).error).toBe('identity_conflict')
  })

  it('refuses a rename to an address another user still holds', async () => {
    await grant('a@example.com')
    await grant('b@example.com')
    await signIn('100', 'a@example.com')
    await signIn('200', 'b@example.com')
    expect((await signIn('100', 'b@example.com')).error).toBe('identity_conflict')
    expect((await allUsers()).map((user) => user.email).sort()).toEqual([
      'a@example.com',
      'b@example.com',
    ])
  })

  it('merges the entries of a renamed account, so closing the new one shuts it out', async () => {
    await grant('old@example.com')
    await signIn('100', 'old@example.com')
    const added = await grant('new@example.com')
    const { cookie } = await signIn('100', 'new@example.com')
    expect(await statusWith(cookie)).toBe(200)
    expect(await entries()).toMatchObject([
      { id: added.id, email: 'new@example.com', googleSub: '100' },
    ])

    await db
      .update(schema.adminAccess)
      .set({ active: false })
      .where(eq(schema.adminAccess.id, added.id))
    expect(await statusWith(cookie)).toBe(403)
    expect((await signIn('100', 'new@example.com')).error).toBe('admin_access_required')

    await db.delete(schema.adminAccess).where(eq(schema.adminAccess.id, added.id))
    expect(await statusWith(cookie)).toBe(403)
    expect((await signIn('100', 'new@example.com')).error).toBe('admin_access_required')
  })

  it('refuses a renamed account while the entry of its new address is inactive', async () => {
    await grant('old@example.com')
    await signIn('100', 'old@example.com')
    const added = await grant('new@example.com')
    await db
      .update(schema.adminAccess)
      .set({ active: false })
      .where(eq(schema.adminAccess.id, added.id))
    expect((await signIn('100', 'new@example.com')).error).toBe('admin_access_required')
    // Its own entry is not lost: the address decides, once open again.
    expect(await entries()).toHaveLength(2)
  })

  it('merges once when two requests of a renamed account arrive together', async () => {
    const { checkAdminIdentity } = await import('~~/server/utils/adminAccess')
    await grant('old@example.com')
    await signIn('100', 'old@example.com')
    await grant('new@example.com')
    const identity = { email: 'new@example.com', googleSub: '100' }
    const results = await Promise.all([1, 2, 3].map(() => checkAdminIdentity(identity)))
    expect(results).toEqual(['granted', 'granted', 'granted'])
    expect(await entries()).toMatchObject([identity])
  })

  it('lets a renamed account take the address of a user that lost its access', async () => {
    const lost = await grant('c@example.com')
    const former = await signIn('300', 'c@example.com')
    await db.delete(schema.adminAccess).where(eq(schema.adminAccess.id, lost.id))
    await grant('a@example.com')
    await signIn('100', 'a@example.com')

    // Someone without access does not clear anybody out.
    expect((await signIn('999', 'c@example.com')).error).toBe('identity_conflict')

    const { error, cookie } = await signIn('100', 'c@example.com')
    expect(error).toBeNull()
    expect(await statusWith(cookie)).toBe(200)
    expect(await statusWith(former.cookie)).toBe(401)
    expect(await allUsers()).toMatchObject([{ email: 'c@example.com' }])
    expect(await entries()).toMatchObject([{ email: 'c@example.com', googleSub: '100' }])
  })

  it('settles two accounts that swapped their addresses by relinking both entries', async () => {
    const a = await grant('a@example.com')
    const b = await grant('b@example.com')
    await signIn('100', 'a@example.com')
    await signIn('200', 'b@example.com')
    expect((await signIn('100', 'b@example.com')).error).toBe('identity_conflict')
    expect((await signIn('200', 'a@example.com')).error).toBe('identity_conflict')

    await relinkAdminAccess(a.id)
    await relinkAdminAccess(b.id)
    expect((await signIn('100', 'b@example.com')).error).toBeNull()
    expect((await signIn('200', 'a@example.com')).error).toBeNull()
    const bound = (await entries()).map(({ email, googleSub }) => `${email} ${googleSub}`)
    expect(bound.sort()).toEqual(['a@example.com 200', 'b@example.com 100'])
  })

  it('never locks out a recreated reserve admin', async () => {
    const old = await signIn('100', RESERVE)
    const fresh = await signIn('200', RESERVE)
    expect(fresh.error).toBeNull()
    expect(await statusWith(fresh.cookie)).toBe(200)
    expect(await statusWith(old.cookie)).toBe(401)
    const links = await db.select().from(schema.accounts)
    expect(links.map((link) => link.accountId)).toEqual(['200'])
  })

  it('frees a reserve address held by a user who was renamed in Google', async () => {
    await grant('a@example.com')
    await signIn('100', RESERVE)
    await signIn('200', 'a@example.com')
    const { error, cookie } = await signIn('200', RESERVE)
    expect(error).toBeNull()
    expect(await statusWith(cookie)).toBe(200)
    expect(await allUsers()).toMatchObject([{ email: RESERVE }])
  })

  it('refuses an address Google has not verified, the reserve one included', async () => {
    await signIn('100', RESERVE)
    const forged = await signInWithGoogle(auth, {
      sub: '200',
      email: RESERVE,
      emailVerified: false,
    })
    expect(forged.error).not.toBeNull()
    const links = await db.select().from(schema.accounts)
    expect(links.map((link) => link.accountId)).toEqual(['100'])
  })

  it('binds once when two accounts reach the same empty entry together', async () => {
    const { checkAdminIdentity } = await import('~~/server/utils/adminAccess')
    await grant('council@example.com')
    const results = await Promise.all(
      ['100', '200'].map((googleSub) =>
        checkAdminIdentity({ email: 'council@example.com', googleSub })
      )
    )
    expect(results.sort()).toEqual(['conflict', 'granted'])
  })

  it('keeps an inactive entry closed whatever address the account has', async () => {
    const entry = await grant('old@example.com')
    await signIn('100', 'old@example.com')
    await db
      .update(schema.adminAccess)
      .set({ active: false })
      .where(eq(schema.adminAccess.id, entry.id))
    expect((await signIn('100', 'old@example.com')).error).toBe('admin_access_required')
    expect((await signIn('100', 'new@example.com')).error).toBe('admin_access_required')
    // A new entry for its new address lets it back in and takes the binding.
    await grant('new@example.com')
    expect((await signIn('100', 'new@example.com')).error).toBeNull()
    const [bound] = await db
      .select()
      .from(schema.adminAccess)
      .where(eq(schema.adminAccess.googleSub, '100'))
    expect(bound?.email).toBe('new@example.com')
  })

  it('closes every session of an account at once, and only its own', async () => {
    vi.stubEnv('SESSION_REVOKE_TOKEN', TOKEN)
    await grant('a@example.com')
    await grant('b@example.com')
    const first = await signIn('100', 'a@example.com')
    const other = await signIn('200', 'b@example.com')
    const [user] = await db
      .select()
      .from(schema.users)
      .where(eq(schema.users.email, 'a@example.com'))
    // More than the 100 rows better-auth's adapter reads by default.
    await db.insert(schema.sessions).values(
      Array.from({ length: 150 }, (_, n) => ({
        id: `s${n}`,
        token: `t${n}`,
        userId: user!.id,
        expiresAt: new Date(Date.now() + 60_000),
      }))
    )

    expect((await callRevoke('100')).json).toEqual({ matched: true })
    expect(await statusWith(first.cookie)).toBe(401)
    expect(await statusWith(other.cookie)).toBe(200)
    expect(await db.select().from(schema.sessions)).toHaveLength(1)
    expect(await db.select().from(schema.auditLog)).toMatchObject([
      { action: 'sessions.revoke', targetId: user!.id },
    ])

    expect((await callRevoke('555')).json).toEqual({ matched: false })
    expect((await signIn('100', 'a@example.com')).error).toBeNull()
  })
})
