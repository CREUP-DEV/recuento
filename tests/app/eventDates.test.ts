import { describe, expect, it } from 'vitest'
import { toEventDateInput } from '@/utils/eventDates'

describe('toEventDateInput', () => {
  it.each([
    ['2026-12-05 00:00:00+01', '2026-12-05'],
    ['2026-06-01 00:00:00+02', '2026-06-01'],
    ['2026-12-05 23:30:00+01', '2026-12-05'],
    ['2026-12-05 00:00:00.123+01', '2026-12-05'],
    ['2026-12-05 00:00:00+05:30', '2026-12-05'],
    ['2026-12-05 00:00:00-03', '2026-12-05'],
    ['2026-12-05', '2026-12-05'],
  ])('keeps the stored calendar date of %s', (stored, expected) => {
    expect(toEventDateInput(stored)).toBe(expected)
  })

  // The old toISOString().slice(0, 10) gave 2026-12-04 here: midnight in
  // Madrid is 23:00 UTC the day before, and saving the form stored that date.
  it('does not move a midnight start to the previous day', () => {
    expect(new Date('2026-12-05T00:00:00+01:00').toISOString().slice(0, 10)).toBe('2026-12-04')
    expect(toEventDateInput('2026-12-05 00:00:00+01')).toBe('2026-12-05')
  })

  it('uses the local date for other formats', () => {
    const date = new Date(2026, 11, 5, 0, 30)
    expect(toEventDateInput(date.toISOString())).toBe('2026-12-05')
  })

  it.each([null, undefined, '', 'not a date'])('returns an empty string for %s', (value) => {
    expect(toEventDateInput(value)).toBe('')
  })
})
