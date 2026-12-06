import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '~~/server/db'
import { adminAccess } from '~~/server/db/schema'
import { logError } from '~~/server/utils/logger'
import {
  clearEnvAdminEmailsCache,
  getEnvAdminEmails,
  isAdminEmailAuthorized,
  isEnvAdminEmail,
  normalizeAdminEmail,
} from '~~/server/utils/adminAccess'

// No PostgreSQL: the db client is a stub whose select chain resolves to
// `dbState.rows` and records what each call was given, so the WHERE clause
// can be rendered and checked. The logger is silenced so its calls can be
// asserted.
const dbState = vi.hoisted(() => ({
  rows: [] as Array<{ id: string }>,
  queries: [] as Array<{ fields: unknown; table: unknown; where: unknown; limit: unknown }>,
}))

vi.mock('~~/server/db', () => ({
  db: {
    select: vi.fn((fields: unknown) => ({
      from: (table: unknown) => ({
        where: (where: unknown) => ({
          limit: async (limit: unknown) => {
            dbState.queries.push({ fields, table, where, limit })
            return dbState.rows
          },
        }),
      }),
    })),
  },
}))
vi.mock('~~/server/utils/logger', () => ({
  logError: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
}))

const select = vi.mocked(db.select)
const logErrorMock = vi.mocked(logError)

const TTL_MS = 60_000

const dialect = new PgDialect()

/**
 * Asserts that exactly one admin_access lookup ran and that it only matches
 * an active row for `normalizedEmail`: the stub returns `dbState.rows` for any
 * WHERE, so this is what proves the filter itself.
 */
function expectActiveRowLookup(normalizedEmail: string) {
  expect(dbState.queries).toHaveLength(1)
  const [query] = dbState.queries
  expect(query!.table).toBe(adminAccess)
  expect(query!.fields).toEqual({ id: adminAccess.id })
  expect(query!.limit).toBe(1)

  const { sql, params } = dialect.sqlToQuery(query!.where as SQL)
  expect(sql).toBe('("admin_access"."email" = $1 and "admin_access"."active" = $2)')
  expect(params).toEqual([normalizedEmail, true])
}

beforeEach(() => {
  clearEnvAdminEmailsCache()
  dbState.rows = []
  dbState.queries = []
  select.mockClear()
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

describe('isAdminEmailAuthorized', () => {
  it('authorises an ADMIN_EMAILS address without touching the database', async () => {
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
    await expect(isAdminEmailAuthorized(' Admin@Example.com ')).resolves.toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(dbState.queries).toEqual([])
  })

  it('refuses an empty email without touching the database', async () => {
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
    await expect(isAdminEmailAuthorized('   ')).resolves.toBe(false)
    expect(select).not.toHaveBeenCalled()
    expect(dbState.queries).toEqual([])
  })

  it('falls back to an active admin_access row for other addresses', async () => {
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
    dbState.rows = [{ id: 'row1' }]
    await expect(isAdminEmailAuthorized('db-admin@example.com')).resolves.toBe(true)
    expect(select).toHaveBeenCalledTimes(1)
    expectActiveRowLookup('db-admin@example.com')
  })

  it('looks the address up trimmed and lowercased', async () => {
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
    dbState.rows = [{ id: 'row1' }]
    await expect(isAdminEmailAuthorized('  DB-Admin@Example.COM\t')).resolves.toBe(true)
    expectActiveRowLookup('db-admin@example.com')
  })

  it('refuses an address that is neither in ADMIN_EMAILS nor in the database', async () => {
    vi.stubEnv('ADMIN_EMAILS', 'admin@example.com')
    dbState.rows = []
    await expect(isAdminEmailAuthorized('stranger@example.com')).resolves.toBe(false)
    expect(select).toHaveBeenCalledTimes(1)
    expectActiveRowLookup('stranger@example.com')
  })

  it('still checks the database when ADMIN_EMAILS is empty', async () => {
    vi.stubEnv('ADMIN_EMAILS', '')
    dbState.rows = []
    await expect(isAdminEmailAuthorized('admin@example.com')).resolves.toBe(false)
    expectActiveRowLookup('admin@example.com')

    dbState.queries = []
    dbState.rows = [{ id: 'row1' }]
    await expect(isAdminEmailAuthorized('admin@example.com')).resolves.toBe(true)
    expectActiveRowLookup('admin@example.com')
  })
})
