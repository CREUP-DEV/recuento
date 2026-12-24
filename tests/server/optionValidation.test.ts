import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { isApiErrorKey } from '~~/shared/constants/apiErrors'
import {
  MAX_OPTIONS_PER_REQUEST,
  reorderOptionsSchema,
  setCountSchema,
} from '~~/server/validation/options'

/** The key readValidatedJsonBody would send for this payload. `null` = valid. */
function errorKey(schema: z.ZodType, input: unknown) {
  const result = schema.safeParse(input)
  if (result.success) return null
  return (
    result.error.issues.map((issue) => issue.message).find(isApiErrorKey) ?? 'invalidRequestBody'
  )
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `opt${i}`)

describe('reorderOptionsSchema', () => {
  it('accepts an order with hex color overrides', () => {
    expect(
      reorderOptionsSchema.parse({ orderedIds: ['a', 'b'], colorOverrides: { a: '#A1b2C3' } })
    ).toEqual({ orderedIds: ['a', 'b'], colorOverrides: { a: '#A1b2C3' } })
    expect(errorKey(reorderOptionsSchema, { orderedIds: ['a'] })).toBeNull()
  })

  it.each([
    ['a named color', 'red'],
    ['a short hex', '#abc'],
    ['a CSS expression', 'url(https://example.org/x.png)'],
    ['a style injection', '#000000; background: red'],
  ])('rejects %s as a color override', (_label, color) => {
    expect(
      errorKey(reorderOptionsSchema, { orderedIds: ['a'], colorOverrides: { a: color } })
    ).toBe('invalidColor')
  })

  it('caps the number of ids and overrides', () => {
    expect(errorKey(reorderOptionsSchema, { orderedIds: ids(MAX_OPTIONS_PER_REQUEST) })).toBeNull()
    expect(errorKey(reorderOptionsSchema, { orderedIds: ids(MAX_OPTIONS_PER_REQUEST + 1) })).toBe(
      'invalidRequestBody'
    )

    const overrides = (n: number) => Object.fromEntries(ids(n).map((id) => [id, '#000000']))
    expect(
      errorKey(reorderOptionsSchema, { orderedIds: ['a'], colorOverrides: overrides(100) })
    ).toBeNull()
    expect(
      errorKey(reorderOptionsSchema, { orderedIds: ['a'], colorOverrides: overrides(101) })
    ).toBe('invalidRequestBody')
  })

  it('rejects empty, oversized or non-string ids', () => {
    expect(errorKey(reorderOptionsSchema, { orderedIds: [] })).toBe('invalidRequestBody')
    expect(errorKey(reorderOptionsSchema, { orderedIds: [''] })).toBe('invalidRequestBody')
    expect(errorKey(reorderOptionsSchema, { orderedIds: ['a'.repeat(65)] })).toBe(
      'invalidRequestBody'
    )
    expect(errorKey(reorderOptionsSchema, { orderedIds: [1] })).toBe('invalidRequestBody')
    expect(
      errorKey(reorderOptionsSchema, {
        orderedIds: ['a'],
        colorOverrides: { ['a'.repeat(65)]: '#000000' },
      })
    ).toBe('invalidRequestBody')
  })
})

describe('setCountSchema', () => {
  it('accepts whole counts from 0 to 999999', () => {
    for (const count of [0, 999_999]) {
      const body = { count, expectedVersion: 0 }
      expect(setCountSchema.parse(body)).toEqual(body)
    }
  })

  it.each([[-1], [1_000_000], [1.5], ['5'], [null]])('rejects %s', (count) => {
    expect(errorKey(setCountSchema, { count, expectedVersion: 0 })).toBe('invalidRequestBody')
  })

  it('requires the version the operator saw', () => {
    expect(errorKey(setCountSchema, { count: 1 })).toBe('invalidRequestBody')
  })
})
