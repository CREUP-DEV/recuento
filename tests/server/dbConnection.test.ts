import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Pool } from 'pg'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_TIME_ZONE } from '~~/shared/constants/time'

// The pool is only constructed: nothing here connects to PostgreSQL.
vi.mock('pg', () => ({
  Pool: vi.fn(function FakePool() {
    return { on: vi.fn() }
  }),
}))
vi.mock('drizzle-orm/node-postgres', () => ({ drizzle: vi.fn(() => ({})) }))
// A developer's .env must not leak into the module under test.
vi.mock('dotenv/config', () => ({}))

async function importPoolOptions() {
  vi.resetModules()
  vi.mocked(Pool).mockClear()
  await import('~~/server/db')
  return vi.mocked(Pool).mock.calls[0]![0] as { options: string }
}

beforeEach(() => {
  vi.stubEnv('DATABASE_URL', 'postgres://user:secret@localhost:5432/recuento')
})

describe('database pool', () => {
  it.each(['UTC', 'America/New_York', 'Asia/Tokyo', ''])(
    'sets the session zone to APP_TIME_ZONE with TZ=%j',
    async (tz) => {
      vi.stubEnv('TZ', tz)

      const { options } = await importPoolOptions()

      expect(options).toContain(`-c timezone=${APP_TIME_ZONE}`)
      expect(options).toContain('-c statement_timeout=30000')
    }
  )
})

describe('migration runner', () => {
  // ops/migrate.mjs runs outside Nitro and cannot import the TypeScript
  // constant, so it repeats the zone: keep the two in step.
  it('uses APP_TIME_ZONE as its session zone, never the process TZ', () => {
    const source = readFileSync(resolve(process.cwd(), 'ops/migrate.mjs'), 'utf8')
    expect(source).toContain(`const MIGRATION_TIME_ZONE = '${APP_TIME_ZONE}'`)
    expect(source).not.toMatch(/process\.env\.TZ/)
  })
})
