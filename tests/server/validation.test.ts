import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { isApiErrorKey } from '~~/shared/constants/apiErrors'
import { createAdminAccessSchema, updateAdminAccessSchema } from '~~/server/validation/adminAccess'
import {
  createEventSchema,
  updateEventSchema,
  validateEventDateRange,
} from '~~/server/validation/events'
import { createOptionSchema, updateOptionSchema } from '~~/server/validation/options'
import { createVoteSchema, updateVoteSchema } from '~~/server/validation/votes'

/**
 * The key readValidatedJsonBody would send for this payload: the first issue
 * message that is an API error key, else invalidRequestBody. `null` = valid.
 */
function errorKey(schema: z.ZodType, input: unknown) {
  const result = schema.safeParse(input)
  if (result.success) return null
  return (
    result.error.issues.map((issue) => issue.message).find(isApiErrorKey) ?? 'invalidRequestBody'
  )
}

function errorFields(schema: z.ZodType, input: unknown) {
  const result = schema.safeParse(input)
  if (result.success) return []
  return [...new Set(result.error.issues.map((issue) => issue.path.join('.')))]
}

function parse<Schema extends z.ZodType>(schema: Schema, input: unknown): z.infer<Schema> {
  return schema.parse(input)
}

describe('every custom schema message is an API error key', () => {
  const schemas = {
    createAdminAccessSchema,
    updateAdminAccessSchema,
    createEventSchema,
    updateEventSchema,
    createOptionSchema,
    updateOptionSchema,
    createVoteSchema,
    updateVoteSchema,
  }
  const badPayloads: unknown[] = [
    {},
    { slug: 'Mal Slug', startDate: 'x', endDate: 'y', banner: '/x.png', name: '' },
    { color: 'red', shortcut: 'ab', label: '' },
    { email: 'no', active: 'yes', minimumVotes: 0, maxWinners: 1.5 },
  ]

  it.each(Object.entries(schemas))('%s', (_name, schema) => {
    for (const payload of badPayloads) {
      const result = schema.safeParse(payload)
      if (result.success) continue
      for (const issue of result.error.issues) {
        // Built-in zod messages are English sentences; our own are keys.
        if (/^[a-z][A-Za-z]+$/.test(issue.message)) expect(isApiErrorKey(issue.message)).toBe(true)
      }
    }
  })
})

describe('events validation', () => {
  const valid = { name: 'Asamblea', startDate: '2026-03-01', endDate: '2026-03-02' }

  describe('createEventSchema', () => {
    it('accepts a minimal payload and defaults visible to true', () => {
      expect(parse(createEventSchema, valid)).toEqual({ ...valid, visible: true })
    })

    it('keeps an explicit visible false and a slug', () => {
      expect(
        parse(createEventSchema, { ...valid, slug: 'asamblea-2026', visible: false })
      ).toMatchObject({ slug: 'asamblea-2026', visible: false })
    })

    it('requires name, startDate and endDate', () => {
      expect(errorFields(createEventSchema, {})).toEqual(
        expect.arrayContaining(['name', 'startDate', 'endDate'])
      )
      expect(errorKey(createEventSchema, {})).toBe('invalidRequestBody')
    })

    it('limits the name to 1..500 characters', () => {
      expect(errorKey(createEventSchema, { ...valid, name: '' })).toBe('invalidRequestBody')
      expect(errorKey(createEventSchema, { ...valid, name: 'x'.repeat(500) })).toBeNull()
      expect(errorKey(createEventSchema, { ...valid, name: 'x'.repeat(501) })).toBe(
        'invalidRequestBody'
      )
    })

    it('rejects an end date before the start date with invalidDateRange on endDate', () => {
      const input = { ...valid, startDate: '2026-03-02', endDate: '2026-03-01' }
      expect(errorKey(createEventSchema, input)).toBe('invalidDateRange')
      expect(errorFields(createEventSchema, input)).toEqual(['endDate'])
    })

    it('accepts the same start and end', () => {
      expect(
        errorKey(createEventSchema, {
          ...valid,
          startDate: '2026-03-01T10:00',
          endDate: '2026-03-01T10:00',
        })
      ).toBeNull()
    })

    it('compares datetimes, not only dates', () => {
      expect(
        errorKey(createEventSchema, {
          ...valid,
          startDate: '2026-03-01T10:00',
          endDate: '2026-03-01T09:59',
        })
      ).toBe('invalidDateRange')
    })

    it('reports an impossible start date as a format error, not a range error', () => {
      // new Date rolls 2026-02-30 over to 2026-03-02, after the end date.
      expect(
        errorKey(createEventSchema, { ...valid, startDate: '2026-02-30', endDate: '2026-03-01' })
      ).toBe('invalidDateFormat')
    })
  })

  describe('date fields', () => {
    const check = (date: string) =>
      errorKey(createEventSchema, { ...valid, startDate: date, endDate: date })

    it.each([
      '2026-03-01',
      '2026-03-01T00:00',
      '2026-03-01T23:59',
      '2026-03-01T23:59:59',
      '2024-02-29',
      '2000-02-29',
      '2026-01-31',
      '2026-04-30',
      '2026-12-31T12:30:00',
    ])('accepts %s', (date) => {
      expect(check(date)).toBeNull()
    })

    it.each([
      '2026-3-1',
      '01/03/2026',
      '2026-03-01 10:00',
      '2026-03-01T10',
      '2026-03-01T10:00Z',
      '2026-03-01T10:00:00.000',
      '2026-03-01T10:00+01:00',
      '',
      ' 2026-03-01',
    ])('rejects the malformed %j with invalidDateFormat', (date) => {
      expect(check(date)).toBe('invalidDateFormat')
    })

    it.each([
      '2026-02-30',
      '2026-02-29',
      '2100-02-29',
      '2026-04-31',
      '2026-13-01',
      '2026-00-10',
      '2026-01-00',
      '2026-01-32',
      '2026-03-01T25:00',
      '2026-03-01T24:00',
      '2026-03-01T10:60',
      '2026-03-01T10:00:60',
    ])('rejects the impossible %s with invalidDateFormat', (date) => {
      expect(check(date)).toBe('invalidDateFormat')
    })

    it('rejects non-string dates', () => {
      expect(check(20260301 as unknown as string)).toBe('invalidRequestBody')
    })

    it('applies to updates too, even without the other date', () => {
      expect(errorKey(updateEventSchema, { startDate: '2026-02-30' })).toBe('invalidDateFormat')
      expect(errorKey(updateEventSchema, { endDate: '2026-03-01T25:00' })).toBe('invalidDateFormat')
      expect(errorFields(updateEventSchema, { endDate: '2026-13-01' })).toEqual(['endDate'])
    })
  })

  describe('event slug', () => {
    it('trims and accepts lowercase letters, digits and hyphens', () => {
      expect(parse(createEventSchema, { ...valid, slug: '  asamblea-2026 ' }).slug).toBe(
        'asamblea-2026'
      )
    })

    it.each(['Asamblea', 'asamblea 2026', 'asamblea_2026', 'ñandu', 'a/b'])(
      'rejects %j with invalidSlug',
      (slug) => {
        expect(errorKey(createEventSchema, { ...valid, slug })).toBe('invalidSlug')
      }
    )

    it.each(['admin', 'api', 'events', ' health '])('rejects the reserved %j', (slug) => {
      expect(errorKey(createEventSchema, { ...valid, slug })).toBe('invalidSlug')
      expect(errorKey(updateEventSchema, { slug })).toBe('invalidSlug')
    })

    it('accepts slugs that only start like a reserved one', () => {
      expect(errorKey(createEventSchema, { ...valid, slug: 'admin-2' })).toBeNull()
    })

    it('limits the slug to 1..100 characters', () => {
      expect(errorKey(createEventSchema, { ...valid, slug: '' })).toBe('invalidSlug')
      expect(errorKey(createEventSchema, { ...valid, slug: '   ' })).toBe('invalidSlug')
      expect(errorKey(createEventSchema, { ...valid, slug: 'a'.repeat(100) })).toBeNull()
      expect(errorKey(createEventSchema, { ...valid, slug: 'a'.repeat(101) })).toBe(
        'invalidRequestBody'
      )
    })
  })

  describe('updateEventSchema', () => {
    it('accepts an empty body (the handler reports missing fields)', () => {
      expect(parse(updateEventSchema, {})).toEqual({})
    })

    it('does not default visible on update', () => {
      expect(parse(updateEventSchema, { name: 'Otra' })).toEqual({ name: 'Otra' })
    })

    it('checks the range only when both dates are present', () => {
      expect(errorKey(updateEventSchema, { endDate: '2020-01-01' })).toBeNull()
      expect(errorKey(updateEventSchema, { startDate: '2026-03-02', endDate: '2026-03-01' })).toBe(
        'invalidDateRange'
      )
    })

    it('accepts only null as a banner, which removes it', () => {
      expect(parse(updateEventSchema, { banner: null }).banner).toBeNull()
    })

    // Pointing an event at a stored file could share it with another event,
    // whose next upload would delete it.
    it.each([
      '/banners/abc-123_X.webp',
      '/banners/abc.png',
      'banners/abc.webp',
      '/banners/../secret.webp',
      '/banners/a/b.webp',
      'https://example.com/banners/a.webp',
      '/banners/.webp',
      '',
      42,
    ])('rejects the banner %j with invalidBannerPath', (banner) => {
      expect(errorKey(updateEventSchema, { banner })).toBe('invalidBannerPath')
    })
  })

  describe('validateEventDateRange', () => {
    it('accepts ordered and equal values', () => {
      expect(validateEventDateRange('2026-03-01', '2026-03-02')).toBe(true)
      expect(validateEventDateRange('2026-03-01T10:00', '2026-03-01T10:00')).toBe(true)
    })

    it('rejects reversed values', () => {
      expect(validateEventDateRange('2026-03-02', '2026-03-01')).toBe(false)
    })

    it('rejects unparseable values', () => {
      expect(validateEventDateRange('nope', '2026-03-01')).toBe(false)
      expect(validateEventDateRange('2026-03-01', 'nope')).toBe(false)
    })

    it('understands the timestamps PostgreSQL returns for stored events', () => {
      // The PATCH handler mixes a stored value with a new one.
      expect(validateEventDateRange('2026-03-01 09:00:00+00', '2026-03-01T12:00')).toBe(true)
      expect(validateEventDateRange('2026-03-01', '2026-03-05 00:00:00+00')).toBe(true)
      expect(validateEventDateRange('2026-03-05 00:00:00+00', '2026-03-01')).toBe(false)
    })

    // Naive values are wall-clock time in APP_TIME_ZONE (the PostgreSQL
    // session zone); values with an offset are instants. The process TZ must
    // not change the answer.
    describe.each(['UTC', 'Europe/Madrid', 'America/New_York'])('with TZ=%s', (tz) => {
      beforeEach(() => {
        vi.stubEnv('TZ', tz)
      })

      it('treats a date-only value as midnight in Madrid, like the stored value', () => {
        expect(validateEventDateRange('2026-03-01', '2026-03-01 00:00:00+01')).toBe(true)
        expect(validateEventDateRange('2026-03-01 00:00:00+01', '2026-03-01')).toBe(true)
      })

      it('uses the summer offset for a stored summer value', () => {
        expect(validateEventDateRange('2026-07-01', '2026-07-01 00:00:00+02')).toBe(true)
        expect(validateEventDateRange('2026-07-01T00:30', '2026-07-01 00:00:00+02')).toBe(false)
        expect(validateEventDateRange('2026-06-30 23:59:59+02', '2026-07-01')).toBe(true)
      })

      it('compares a naive date-time with a date-only value on the same clock', () => {
        expect(validateEventDateRange('2026-03-01T01:00', '2026-03-01')).toBe(false)
        expect(validateEventDateRange('2026-03-01', '2026-03-01T00:00')).toBe(true)
        expect(
          createEventSchema.safeParse({
            ...valid,
            startDate: '2026-03-01T01:00',
            endDate: '2026-03-01',
          }).success
        ).toBe(false)
      })

      it('compares values with different offsets as instants', () => {
        expect(validateEventDateRange('2026-03-01 00:00:00+01', '2026-02-28T23:00:00Z')).toBe(true)
        expect(validateEventDateRange('2026-03-01 00:00:00+01', '2026-02-28T22:59:59Z')).toBe(false)
        expect(validateEventDateRange('2026-02-28 23:59:59.5+01:00', '2026-03-01')).toBe(true)
      })

      it('uses the offset in force on the day of a DST change', () => {
        // 2026-03-29 03:30 in Madrid is already summer time (+02).
        expect(validateEventDateRange('2026-03-29T03:30', '2026-03-29 01:30:00+00')).toBe(true)
        expect(validateEventDateRange('2026-03-29T03:30', '2026-03-29 01:29:00+00')).toBe(false)
      })
    })
  })
})

describe('votes validation', () => {
  describe.each([
    ['createVoteSchema', createVoteSchema],
    ['updateVoteSchema', updateVoteSchema],
  ] as const)('%s', (_name, schema) => {
    it('accepts the full payload', () => {
      const payload = {
        name: 'Aprobación del acta',
        slug: 'acta',
        visible: false,
        minimumVotes: 10,
        maxWinners: 2,
        confettiEnabled: true,
      }
      expect(parse(schema, payload)).toEqual(payload)
    })

    it('accepts null minimumVotes and maxWinners', () => {
      expect(parse(schema, { name: 'Voto', minimumVotes: null, maxWinners: null })).toMatchObject({
        minimumVotes: null,
        maxWinners: null,
      })
    })

    it.each([0, -1, 1.5, '3'])('rejects minimumVotes %j', (minimumVotes) => {
      expect(errorKey(schema, { name: 'Voto', minimumVotes })).toBe('invalidRequestBody')
      expect(errorFields(schema, { name: 'Voto', minimumVotes })).toEqual(['minimumVotes'])
    })

    it.each([0, 2.5, true])('rejects maxWinners %j', (maxWinners) => {
      expect(errorKey(schema, { name: 'Voto', maxWinners })).toBe('invalidRequestBody')
    })

    it('limits the name to 1..500 characters', () => {
      expect(errorKey(schema, { name: '' })).toBe('invalidRequestBody')
      expect(errorKey(schema, { name: 'x'.repeat(500) })).toBeNull()
      expect(errorKey(schema, { name: 'x'.repeat(501) })).toBe('invalidRequestBody')
    })

    it('trims the slug and rejects bad characters with invalidSlug', () => {
      expect(parse(schema, { name: 'Voto', slug: ' voto-1 ' }).slug).toBe('voto-1')
      expect(errorKey(schema, { name: 'Voto', slug: 'Voto 1' })).toBe('invalidSlug')
      expect(errorKey(schema, { name: 'Voto', slug: '' })).toBe('invalidSlug')
      expect(errorKey(schema, { name: 'Voto', slug: 'a'.repeat(101) })).toBe('invalidRequestBody')
    })

    it('does not reserve event slugs for votes', () => {
      expect(errorKey(schema, { name: 'Voto', slug: 'admin' })).toBeNull()
    })

    it('rejects a non-boolean visible', () => {
      expect(errorKey(schema, { name: 'Voto', visible: 'true' })).toBe('invalidRequestBody')
    })
  })

  it('requires a name and defaults visible to true on create', () => {
    expect(errorFields(createVoteSchema, {})).toEqual(['name'])
    expect(parse(createVoteSchema, { name: 'Voto' })).toEqual({ name: 'Voto', visible: true })
  })

  it('accepts an empty update without defaults', () => {
    expect(parse(updateVoteSchema, {})).toEqual({})
  })
})

describe('options validation', () => {
  it('accepts a full option and defaults canWin to true on create', () => {
    expect(parse(createOptionSchema, { label: 'Sí', color: '#22C55e', shortcut: 's' })).toEqual({
      label: 'Sí',
      color: '#22C55e',
      shortcut: 's',
      canWin: true,
    })
  })

  it('accepts null color and shortcut', () => {
    expect(
      parse(createOptionSchema, { label: 'Abstención', color: null, shortcut: null, canWin: false })
    ).toEqual({ label: 'Abstención', color: null, shortcut: null, canWin: false })
  })

  it('requires a label of 1..500 characters', () => {
    expect(errorFields(createOptionSchema, {})).toEqual(['label'])
    expect(errorKey(createOptionSchema, { label: '' })).toBe('invalidRequestBody')
    expect(errorKey(createOptionSchema, { label: 'x'.repeat(500) })).toBeNull()
    expect(errorKey(createOptionSchema, { label: 'x'.repeat(501) })).toBe('invalidRequestBody')
  })

  it.each(['red', '#fff', '#12345g', '22c55e1', '#22c55e0', 'rgb(0,0,0)'])(
    'rejects the color %j with invalidColor',
    (color) => {
      expect(errorKey(createOptionSchema, { label: 'Sí', color })).toBe('invalidColor')
      expect(errorKey(updateOptionSchema, { color })).toBe('invalidColor')
    }
  )

  it.each(['ab', '', '😀'])(
    'rejects the shortcut %j with requiredShortcutSingleCharacter',
    (shortcut) => {
      expect(errorKey(createOptionSchema, { label: 'Sí', shortcut })).toBe(
        'requiredShortcutSingleCharacter'
      )
      expect(errorKey(updateOptionSchema, { shortcut })).toBe('requiredShortcutSingleCharacter')
    }
  )

  it('accepts digits and symbols as shortcuts', () => {
    expect(errorKey(createOptionSchema, { label: 'Sí', shortcut: '1' })).toBeNull()
    expect(errorKey(createOptionSchema, { label: 'Sí', shortcut: 'ñ' })).toBeNull()
  })

  it('never lets an update change the count', () => {
    const parsed = parse(updateOptionSchema, { label: 'Sí', count: 999 })
    expect(parsed).toEqual({ label: 'Sí' })
    expect(parsed).not.toHaveProperty('count')
  })

  it('does not default canWin on update', () => {
    expect(parse(updateOptionSchema, {})).toEqual({})
    expect(parse(updateOptionSchema, { canWin: false })).toEqual({ canWin: false })
  })
})

describe('admin access validation', () => {
  it('trims and lowercases the email and defaults active to true', () => {
    expect(parse(createAdminAccessSchema, { email: '  Ana.Garcia@Example.ES ' })).toEqual({
      email: 'ana.garcia@example.es',
      active: true,
    })
  })

  it('keeps an explicit active false', () => {
    expect(parse(createAdminAccessSchema, { email: 'a@b.es', active: false }).active).toBe(false)
  })

  it.each(['', 'ana', 'ana@', '@example.es', 'ana garcia@example.es', 42])(
    'rejects the email %j',
    (email) => {
      expect(errorKey(createAdminAccessSchema, { email })).toBe('invalidRequestBody')
      expect(errorFields(createAdminAccessSchema, { email })).toEqual(['email'])
    }
  )

  it('limits the email to 254 characters', () => {
    const domain = '@example.es'
    const local = (length: number) => {
      // Split into dot-separated labels to stay within the 64-char local part.
      const chunks: string[] = []
      let left = length
      while (left > 0) {
        const size = Math.min(60, left)
        chunks.push('a'.repeat(size))
        left -= size + 1
      }
      return chunks.join('.')
    }
    const atLimit = `${local(254 - domain.length)}${domain}`
    expect(atLimit).toHaveLength(254)
    expect(errorKey(createAdminAccessSchema, { email: atLimit })).toBeNull()

    const result = createAdminAccessSchema.safeParse({ email: `a${atLimit}` })
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((issue) => issue.code)).toEqual(['too_big'])
  })

  it('requires a boolean active on update', () => {
    expect(parse(updateAdminAccessSchema, { active: false })).toEqual({ active: false })
    expect(errorKey(updateAdminAccessSchema, {})).toBe('invalidRequestBody')
    expect(errorKey(updateAdminAccessSchema, { active: 'false' })).toBe('invalidRequestBody')
  })
})
