import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it, vi } from 'vitest'
import {
  generateEventSlug,
  generateVoteSlug,
  isReservedEventSlug,
  slugify,
} from '~~/server/utils/slug'

type Executor = Parameters<typeof generateEventSlug>[1]

const dialect = new PgDialect()

function render(query: SQL) {
  return dialect.sqlToQuery(query)
}

/**
 * Minimal stand-in for the Drizzle client: `taken` lists the slugs that
 * findFirst reports as existing. Every call's rendered SQL is recorded.
 */
function fakeExecutor(taken: Iterable<string> = []) {
  const takenSet = new Set(taken)
  const lockKeys: unknown[] = []
  const lookups: { sql: string; params: unknown[] }[] = []

  const findFirst = vi.fn(async ({ where }: { where: SQL }) => {
    const { sql, params } = render(where)
    lookups.push({ sql, params })
    const candidate = params.find((p) => typeof p === 'string' && takenSet.has(p))
    return candidate ? { id: `row-${String(candidate)}` } : undefined
  })

  const execute = vi.fn(async (query: SQL) => {
    lockKeys.push(...render(query).params)
    return []
  })

  const executor = {
    execute,
    query: {
      events: { findFirst },
      votes: { findFirst },
    },
  } as unknown as Executor

  /** The slug each lookup asked about (the param ending the candidate list). */
  const candidates = () =>
    lookups.map(({ params }) => params.find((p) => typeof p === 'string' && /^[a-z0-9-]+$/.test(p)))

  return { executor, execute, findFirst, lockKeys, lookups, candidates }
}

describe('isReservedEventSlug', () => {
  it.each(['admin', 'api', 'banners', 'en', 'es', 'events', 'health', 'local'])(
    'reserves %s',
    (slug) => {
      expect(isReservedEventSlug(slug)).toBe(true)
    }
  )

  it.each(['asamblea', 'admin-2', 'Admin', 'votes', ''])('does not reserve %j', (slug) => {
    expect(isReservedEventSlug(slug)).toBe(false)
  })
})

describe('slugify', () => {
  it('lowercases and joins words with hyphens', () => {
    expect(slugify('Asamblea General Ordinaria')).toBe('asamblea-general-ordinaria')
  })

  it('strips accents and diacritics', () => {
    expect(slugify('Ñandú Pingüino Café')).toBe('nandu-pinguino-cafe')
  })

  it('drops punctuation, underscores and other symbols', () => {
    expect(slugify('¿Votación #1: sí/no? (a_b)')).toBe('votacion-1-sino-ab')
  })

  it('collapses whitespace and repeated hyphens', () => {
    expect(slugify('a   b\t\nc -- d')).toBe('a-b-c-d')
  })

  it('trims leading and trailing hyphens', () => {
    expect(slugify('  --hola mundo--  ')).toBe('hola-mundo')
  })

  it('returns an empty string when nothing usable is left', () => {
    expect(slugify('¡¿!?')).toBe('')
    expect(slugify('')).toBe('')
  })

  it('keeps at most 80 characters', () => {
    expect(slugify('a'.repeat(120))).toBe('a'.repeat(80))
  })

  it('never leaves a trailing hyphen after cutting to 80 characters', () => {
    const slug = slugify(`${'a'.repeat(79)} bcd`)
    expect(slug).toBe('a'.repeat(79))
    expect(slug.endsWith('-')).toBe(false)
  })

  it('counts the 80 characters after the leading hyphen is removed', () => {
    expect(slugify(`-${'b'.repeat(90)}`)).toBe('b'.repeat(80))
  })

  it('produces values accepted by the slug validators', () => {
    for (const input of ['Ñ  ü -- x', `${'z'.repeat(79)} y`, '--a--', 'Café ' + 'é'.repeat(100)]) {
      const slug = slugify(input)
      expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
      expect(slug.length).toBeLessThanOrEqual(80)
    }
  })
})

describe('generateEventSlug', () => {
  it('returns the base slug when it is free', async () => {
    const fake = fakeExecutor()
    await expect(generateEventSlug('Asamblea de Otoño', fake.executor)).resolves.toBe(
      'asamblea-de-otono'
    )
    expect(fake.findFirst).toHaveBeenCalledTimes(1)
  })

  it('takes an advisory lock on the base slug before looking up', async () => {
    const fake = fakeExecutor()
    await generateEventSlug('Asamblea', fake.executor)
    expect(fake.execute).toHaveBeenCalledTimes(1)
    expect(fake.lockKeys).toEqual(['event:asamblea'])
    expect(fake.execute.mock.invocationCallOrder[0]).toBeLessThan(
      fake.findFirst.mock.invocationCallOrder[0]!
    )
  })

  it('falls back to "event" for a name with no usable characters', async () => {
    const fake = fakeExecutor()
    await expect(generateEventSlug('¿?', fake.executor)).resolves.toBe('event')
    expect(fake.lockKeys).toEqual(['event:event'])
  })

  it('adds -2 and then -3 when the slug is taken', async () => {
    const two = fakeExecutor(['asamblea'])
    await expect(generateEventSlug('Asamblea', two.executor)).resolves.toBe('asamblea-2')

    const three = fakeExecutor(['asamblea', 'asamblea-2'])
    await expect(generateEventSlug('Asamblea', three.executor)).resolves.toBe('asamblea-3')
    expect(three.candidates()).toEqual(['asamblea', 'asamblea-2', 'asamblea-3'])
  })

  it('skips reserved slugs even when no row uses them', async () => {
    const fake = fakeExecutor()
    await expect(generateEventSlug('Admin', fake.executor)).resolves.toBe('admin-2')
    await expect(generateEventSlug('API', fakeExecutor().executor)).resolves.toBe('api-2')
  })

  it('combines reserved slugs with taken suffixes', async () => {
    const fake = fakeExecutor(['admin-2'])
    await expect(generateEventSlug('admin', fake.executor)).resolves.toBe('admin-3')
  })

  it('ignores soft-deleted rows and excludes the event being renamed', async () => {
    const fake = fakeExecutor()
    await generateEventSlug('Asamblea', fake.executor, 'evt_123')
    const [lookup] = fake.lookups
    expect(lookup!.params).toContain('evt_123')
    expect(lookup!.sql).toMatch(/"deleted_at" IS NULL/)
    expect(lookup!.sql).toMatch(/<>/)
  })

  it('does not exclude any id when none is given', async () => {
    const fake = fakeExecutor()
    await generateEventSlug('Asamblea', fake.executor)
    expect(fake.lookups[0]!.params).toEqual(['asamblea'])
    expect(fake.lookups[0]!.sql).not.toMatch(/<>/)
  })

  it('gives up after the attempt limit', async () => {
    const taken = ['asamblea', ...Array.from({ length: 200 }, (_, i) => `asamblea-${i + 2}`)]
    const fake = fakeExecutor(taken)
    await expect(generateEventSlug('Asamblea', fake.executor)).rejects.toMatchObject({
      statusCode: 500,
      data: { messageKey: 'slugGenerationFailed' },
    })
    // 100 attempts: the base slug plus -2 .. -100, each one looked up.
    expect(fake.findFirst).toHaveBeenCalledTimes(100)
    expect(fake.candidates().at(-1)).toBe('asamblea-100')
  })

  it('still finds the last suffix within the limit', async () => {
    const taken = ['asamblea', ...Array.from({ length: 98 }, (_, i) => `asamblea-${i + 2}`)]
    const fake = fakeExecutor(taken)
    await expect(generateEventSlug('Asamblea', fake.executor)).resolves.toBe('asamblea-100')
  })
})

describe('generateVoteSlug', () => {
  it('returns the base slug when it is free', async () => {
    const fake = fakeExecutor()
    await expect(generateVoteSlug('Aprobación del acta', 'evt_1', fake.executor)).resolves.toBe(
      'aprobacion-del-acta'
    )
  })

  it('locks and looks up within the event', async () => {
    const fake = fakeExecutor()
    await generateVoteSlug('Presupuesto', 'evt_1', fake.executor)
    expect(fake.lockKeys).toEqual(['vote:evt_1:presupuesto'])
    expect(fake.lookups[0]!.params).toEqual(['evt_1', 'presupuesto'])
    expect(fake.lookups[0]!.sql).toMatch(/"deleted_at" IS NULL/)
  })

  it('falls back to "vote" for a name with no usable characters', async () => {
    const fake = fakeExecutor()
    await expect(generateVoteSlug('!!!', 'evt_1', fake.executor)).resolves.toBe('vote')
  })

  it('adds -2 and then -3 when the slug is taken', async () => {
    const two = fakeExecutor(['presupuesto'])
    await expect(generateVoteSlug('Presupuesto', 'evt_1', two.executor)).resolves.toBe(
      'presupuesto-2'
    )

    const three = fakeExecutor(['presupuesto', 'presupuesto-2'])
    await expect(generateVoteSlug('Presupuesto', 'evt_1', three.executor)).resolves.toBe(
      'presupuesto-3'
    )
  })

  it('does not apply the reserved event slugs to votes', async () => {
    const fake = fakeExecutor()
    await expect(generateVoteSlug('Admin', 'evt_1', fake.executor)).resolves.toBe('admin')
  })

  it('excludes the vote being renamed', async () => {
    const fake = fakeExecutor()
    await generateVoteSlug('Presupuesto', 'evt_1', fake.executor, 'vote_9')
    expect(fake.lookups[0]!.params).toEqual(['evt_1', 'presupuesto', 'vote_9'])
    expect(fake.lookups[0]!.sql).toMatch(/"deleted_at" IS NULL/)
    expect(fake.lookups[0]!.sql).toMatch(/<>/)
  })

  it('gives up after the attempt limit', async () => {
    const taken = ['x', ...Array.from({ length: 200 }, (_, i) => `x-${i + 2}`)]
    const fake = fakeExecutor(taken)
    await expect(generateVoteSlug('x', 'evt_1', fake.executor)).rejects.toMatchObject({
      statusCode: 500,
      data: { messageKey: 'slugGenerationFailed' },
    })
    expect(fake.findFirst).toHaveBeenCalledTimes(100)
    expect(fake.candidates().at(-1)).toBe('x-100')
  })

  it('still finds the last suffix within the limit', async () => {
    const taken = ['x', ...Array.from({ length: 98 }, (_, i) => `x-${i + 2}`)]
    const fake = fakeExecutor(taken)
    await expect(generateVoteSlug('x', 'evt_1', fake.executor)).resolves.toBe('x-100')
  })
})
