import { describe, expect, it } from 'vitest'
import { isUniqueViolation } from '../../server/utils/dbErrors'

const pgUnique = { code: '23505', constraint: 'idx_events_slug_unique_active' }

describe('isUniqueViolation', () => {
  it('recognises a bare pg unique violation', () => {
    expect(isUniqueViolation(pgUnique)).toBe(true)
  })

  it('looks through drizzle-style cause wrappers', () => {
    const wrapped = Object.assign(new Error('Failed query'), { cause: pgUnique })
    expect(isUniqueViolation(wrapped)).toBe(true)
    expect(isUniqueViolation({ cause: { cause: pgUnique } })).toBe(true)
  })

  it('matches the constraint name when one is given', () => {
    expect(isUniqueViolation(pgUnique, 'idx_events_slug_unique_active')).toBe(true)
    expect(isUniqueViolation(pgUnique, ['other', 'idx_events_slug_unique_active'])).toBe(true)
    expect(isUniqueViolation(pgUnique, 'idx_votes_event_slug_unique_active')).toBe(false)
    expect(isUniqueViolation({ code: '23505' }, 'idx_events_slug_unique_active')).toBe(false)
  })

  it('ignores other errors', () => {
    expect(isUniqueViolation(null)).toBe(false)
    expect(isUniqueViolation(new Error('boom'))).toBe(false)
    expect(isUniqueViolation({ code: '23503', constraint: 'fk' })).toBe(false)
    expect(isUniqueViolation('23505')).toBe(false)
  })
})
