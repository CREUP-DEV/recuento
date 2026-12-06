import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatLocaleDate, formatLocaleDateRange, parseApiDate } from '@/utils/localeDates'

describe('parseApiDate', () => {
  it('parses the PostgreSQL timestamptz text form', () => {
    expect(parseApiDate('2026-03-01 00:00:00+01')?.toISOString()).toBe('2026-02-28T23:00:00.000Z')
    expect(parseApiDate('2026-07-01 10:30:00+02')?.toISOString()).toBe('2026-07-01T08:30:00.000Z')
    expect(parseApiDate('2026-03-01 00:00:00.123+05:30')?.toISOString()).toBe(
      '2026-02-28T18:30:00.123Z'
    )
  })

  it('parses ISO strings and Date objects', () => {
    expect(parseApiDate('2026-03-01T12:00:00.000Z')?.toISOString()).toBe('2026-03-01T12:00:00.000Z')
    const date = new Date('2026-03-01T12:00:00Z')
    expect(parseApiDate(date)).toBe(date)
  })

  it('returns null for empty or invalid values', () => {
    expect(parseApiDate(null)).toBeNull()
    expect(parseApiDate(undefined)).toBeNull()
    expect(parseApiDate('')).toBeNull()
    expect(parseApiDate('not a date')).toBeNull()
    expect(parseApiDate(new Date('nope'))).toBeNull()
  })
})

describe.each(['UTC', 'Europe/Madrid', 'America/New_York'])('formatLocaleDate with TZ=%s', (tz) => {
  // Node re-reads TZ at runtime: the old formatter (no timeZone option) gave
  // '28 de febrero de 2026' here when the process ran in UTC.
  beforeEach(() => {
    vi.stubEnv('TZ', tz)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('shows the Madrid day whatever zone the process runs in', () => {
    // Midnight in Madrid is still the previous day in UTC: the server used to
    // render 28 February during SSR while the browser rendered 1 March.
    const stored = '2026-03-01 00:00:00+01'
    expect(formatLocaleDate('es-ES', stored)).toBe('1 de marzo de 2026')
    expect(formatLocaleDate('en-GB', stored)).toBe('1 March 2026')
    expect(formatLocaleDate('en-GB', stored, 'short')).toBe('1 Mar 2026')
  })

  it('returns the input when it cannot be parsed', () => {
    expect(formatLocaleDate('es-ES', 'garbage')).toBe('garbage')
    expect(formatLocaleDate('es-ES', null)).toBe('')
  })
})

describe.each(['UTC', 'Europe/Madrid'])('formatLocaleDateRange with TZ=%s', (tz) => {
  beforeEach(() => {
    vi.stubEnv('TZ', tz)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('writes the shared parts of a range once', () => {
    const range = formatLocaleDateRange('en-GB', '2026-03-01 00:00:00+01', '2026-03-03 00:00:00+01')
    expect(range).toMatch(/^1\s*[–-]\s*3 March 2026$/)
  })

  it('falls back to one date when the end is missing, equal or earlier', () => {
    const start = '2026-03-01 00:00:00+01'
    expect(formatLocaleDateRange('en-GB', start, null)).toBe('1 March 2026')
    expect(formatLocaleDateRange('en-GB', start, start)).toBe('1 March 2026')
    expect(formatLocaleDateRange('en-GB', start, '2026-02-01 00:00:00+01')).toBe('1 March 2026')
    expect(formatLocaleDateRange('en-GB', null, start)).toBe('1 March 2026')
    expect(formatLocaleDateRange('en-GB', null, null)).toBe('')
  })
})
