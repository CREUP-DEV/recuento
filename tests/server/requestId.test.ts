import { describe, expect, it } from 'vitest'
import { resolveRequestId } from '~~/server/utils/requestId'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

describe('resolveRequestId', () => {
  it.each([
    ['a UUID', '3b241101-e2bb-4255-8caf-4136c566a962'],
    ['the shortest accepted id', 'abcd1234'],
    ['the longest accepted id', 'a'.repeat(64)],
  ])('keeps %s', (_label, id) => {
    expect(resolveRequestId(id)).toBe(id)
  })

  it('trims surrounding whitespace', () => {
    expect(resolveRequestId('  abcd-1234  ')).toBe('abcd-1234')
  })

  it.each([
    ['a missing header', undefined],
    ['an empty header', ''],
    ['an id that is too short', 'abc123'],
    ['an id that is too long', 'a'.repeat(65)],
    ['a line break', 'abcd1234\nforged log line'],
    ['spaces inside', 'abcd 1234'],
    ['markup', '<script>alert(1)</script>'],
    ['non-ASCII letters', 'ñandú-12345'],
  ])('replaces %s with a fresh UUID', (_label, header) => {
    const id = resolveRequestId(header)
    expect(id).toMatch(UUID_RE)
    expect(id).not.toBe(header)
  })
})
