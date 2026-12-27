import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { logError } from '~~/server/utils/logger'
import {
  checkAdminIdentity,
  clearEnvAdminEmailsCache,
  getEnvAdminEmails,
  isEnvAdminEmail,
  loadAdminIdentity,
  normalizeAdminEmail,
} from '~~/server/utils/adminAccess'
import { fakeDbState, resetFakeDb, type RecordedQuery } from '../helpers/fakeDb'

// No PostgreSQL: every query is recorded and answered by `respond`. The same
// rules run on a real database in googleIdentity.db.test.ts.
vi.mock('~~/server/db', async () => (await import('../helpers/fakeDb')).fakeDbModule)
vi.mock('~~/server/utils/logger', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}))

const logErrorMock = vi.mocked(logError)

const TTL_MS = 60_000

const dialect = new PgDialect()

/** The WHERE of a recorded query, as SQL. */
function whereOf(query: RecordedQuery) {
  const where = query.calls.find((call) => call.method === 'where')?.args[0]
  return dialect.sqlToQuery(where as SQL)
}

beforeEach(() => {
  clearEnvAdminEmailsCache()
  resetFakeDb()
  logErrorMock.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('normalizeAdminEmail', () => {
  it('trims and lowercases', () => {
    expect(normalizeAdminEmail('  Admin@Example.COM\t')).toBe('admin@example.com')
  })
})

describe('getEnvAdminEmails (ADMIN_EMAILS)', () => {
  it('splits on commas', () => {
    vi.stubEnv('ADMIN_EMAILS', 'a@example.com,b@example.com')
    expect(getEnvAdminEmails()).toEqual(['a@example.com', 'b@example.com'])
  })

  it('splits on any whitespace, mixed with commas', () => {
    vi.stubEnv('ADMIN_EMAILS', ' a@example.com ,b@example.com\n c@example.com\td@example.com,,')
    expect(getEnvAdminEmails()).toEqual([
      'a@example.com',
      'b@example.com',
      'c@example.com',
      'd@example.com',
    ])
  })

  it('normalises case and drops duplicates after normalising', () => {
    vi.stubEnv('ADMIN_EMAILS', 'Admin@Example.com, admin@example.com ADMIN@EXAMPLE.COM, b@x.org')
    expect(getEnvAdminEmails()).toEqual(['admin@example.com', 'b@x.org'])
  })

  it.each([
    ['unset', undefined],
    ['empty', ''],
    ['whitespace only', '   \n '],
  ])('grants nobody and logs an error when %s', (_label, value) => {
    vi.stubEnv('ADMIN_EMAILS', value)
    expect(getEnvAdminEmails()).toEqual([])
    expect(logErrorMock).toHaveBeenCalledTimes(1)
    expect(logErrorMock.mock.calls[0]?.[0]).toBe('adminAccess.env')
    expect(isEnvAdminEmail('')).toBe(false)
  })

  it('does not log again for a missing value while it is cached', () => {
    vi.stubEnv('ADMIN_EMAILS', '')
    getEnvAdminEmails()
    getEnvAdminEmails()
    expect(logErrorMock).toHaveBeenCalledTimes(1)
  })

  it('treats a value of only separators as granting nobody', () => {
    vi.stubEnv('ADMIN_EMAILS', ' , ,, ')
    expect(getEnvAdminEmails()).toEqual([])
  })

  it('caches the parsed list for 60 s', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'))
    vi.stubEnv('ADMIN_EMAILS', 'old@example.com')
    expect(getEnvAdminEmails()).toEqual(['old@example.com'])

    vi.stubEnv('ADMIN_EMAILS', 'new@example.com')
    vi.advanceTimersByTime(TTL_MS - 1)
    expect(getEnvAdminEmails()).toEqual(['old@example.com'])

    vi.advanceTimersByTime(1)
    expect(getEnvAdminEmails()).toEqual(['new@example.com'])
  })

  it('caches an empty value for 60 s too, then picks up a new one', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T10:00:00Z'))
    vi.stubEnv('ADMIN_EMAILS', '')
    expect(getEnvAdminEmails()).toEqual([])

    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
    vi.advanceTimersByTime(TTL_MS - 1)
    expect(getEnvAdminEmails()).toEqual([])
    vi.advanceTimersByTime(1)
    expect(getEnvAdminEmails()).toEqual(['admin@example.com'])
  })

  it('re-reads the env after clearEnvAdminEmailsCache', () => {
    vi.stubEnv('ADMIN_EMAILS', 'old@example.com')
    getEnvAdminEmails()
    vi.stubEnv('ADMIN_EMAILS', 'new@example.com')
    clearEnvAdminEmailsCache()
    expect(getEnvAdminEmails()).toEqual(['new@example.com'])
  })
})

describe('isEnvAdminEmail', () => {
  it('matches regardless of case and surrounding whitespace', () => {
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
    expect(isEnvAdminEmail(' ADMIN@example.com ')).toBe(true)
    expect(isEnvAdminEmail('other@example.com')).toBe(false)
  })

  it('never matches a partial address', () => {
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
    expect(isEnvAdminEmail('admin@example')).toBe(false)
    expect(isEnvAdminEmail('xadmin@example.com')).toBe(false)
  })
})

describe('checkAdminIdentity', () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    id: 'row1',
    email: 'council@example.com',
    googleSub: null,
    active: true,
    ...over,
  })
  const answer = (rows: unknown[], bound: unknown[] = [{ id: 'row1' }]) => {
    fakeDbState.respond = (query) =>
      query.root === 'select'
        ? rows
        : query.calls.some((call) => call.method === 'returning')
          ? bound
          : []
  }
  const check = (googleSub: string | null, email = 'council@example.com') =>
    checkAdminIdentity({ email, googleSub })
  const updates = () => fakeDbState.queries.filter((query) => query.root === 'update')

  beforeEach(() => {
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
  })

  it('grants an ADMIN_EMAILS address with any account, without the database', async () => {
    await expect(check('999', ' Admin@Example.com ')).resolves.toBe('granted')
    await expect(check(null, 'admin@example.com')).resolves.toBe('granted')
    expect(fakeDbState.queries).toEqual([])
  })

  it.each([
    ['an empty address', '100', '   '],
    ['an account without a sub', null, 'council@example.com'],
  ])('denies %s without the database', async (_label, googleSub, email) => {
    await expect(check(googleSub, email)).resolves.toBe('denied')
    expect(fakeDbState.queries).toEqual([])
  })

  it('looks entries up by account and by normalised address', async () => {
    answer([])
    await expect(check('100', ' Council@Example.COM')).resolves.toBe('denied')
    expect(fakeDbState.queries).toHaveLength(1)
    expect(whereOf(fakeDbState.queries[0]!)).toMatchObject({
      sql: '("admin_access"."google_sub" = $1 or "admin_access"."email" = $2)',
      params: ['100', 'council@example.com'],
    })
  })

  it('grants a bound account and follows it to its new address', async () => {
    answer([entry({ googleSub: '100' })])
    await expect(check('100')).resolves.toBe('granted')
    expect(updates()).toEqual([])

    await expect(check('100', 'renamed@example.com')).resolves.toBe('granted')
    expect(updates()[0]!.calls.find((call) => call.method === 'set')?.args[0]).toEqual({
      email: 'renamed@example.com',
    })
  })

  it('leaves the shown address alone when another entry has it', async () => {
    answer([
      entry({ googleSub: '100' }),
      entry({ id: 'row2', email: 'renamed@example.com', googleSub: '200' }),
    ])
    await expect(check('100', 'renamed@example.com')).resolves.toBe('granted')
    expect(updates()).toEqual([])
  })

  it('denies a renamed account while the unbound entry of its address is inactive', async () => {
    answer([
      entry({ googleSub: '100' }),
      entry({ id: 'row2', email: 'renamed@example.com', active: false }),
    ])
    await expect(check('100', 'renamed@example.com')).resolves.toBe('denied')
    expect(updates()).toEqual([])
  })

  it('binds an entry only while it is active and unbound', async () => {
    answer([entry()])
    await expect(check('100')).resolves.toBe('granted')
    const bind = updates().at(-1)!
    expect(bind.transaction).toBeGreaterThan(0)
    expect(whereOf(bind).sql).toBe(
      '("admin_access"."id" = $1 and "admin_access"."active" = $2 and "admin_access"."google_sub" is null)'
    )
  })

  it('never grants by address an entry bound to another account', async () => {
    answer([entry({ googleSub: '100' })])
    await expect(check('200')).resolves.toBe('conflict')
    expect(updates()).toEqual([])
  })

  it.each([
    ['unbound', null],
    ['bound to the same account', '100'],
  ])('denies an inactive entry %s', async (_label, googleSub) => {
    answer([entry({ active: false, googleSub })])
    await expect(check('100')).resolves.toBe('denied')
  })
})

describe('loadAdminIdentity', () => {
  it('gives no sub to a user joined to two Google accounts', async () => {
    const row = { email: 'council@example.com', googleSub: '100' }
    fakeDbState.respond = () => [row]
    await expect(loadAdminIdentity('u1')).resolves.toEqual(row)

    fakeDbState.respond = () => [row, { ...row, googleSub: '200' }]
    await expect(loadAdminIdentity('u1')).resolves.toEqual({ ...row, googleSub: null })

    fakeDbState.respond = () => []
    await expect(loadAdminIdentity('u1')).resolves.toBeNull()
  })
})
