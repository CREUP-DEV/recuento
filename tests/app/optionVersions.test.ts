import { describe, expect, it } from 'vitest'
import { mergeOptionsByVersion } from '~~/shared/utils/optionVersions'

interface Row {
  id: string
  label: string
  count: number
  version?: number
}

const row = (id: string, count: number, version?: number, label = `label-${id}`): Row =>
  version === undefined ? { id, label, count } : { id, label, count, version }

describe('mergeOptionsByVersion', () => {
  it('keeps the newer count when an older snapshot arrives late', () => {
    const merged = mergeOptionsByVersion([row('a', 14, 9)], [row('a', 12, 7)])
    expect(merged).toEqual([row('a', 14, 9)])
  })

  it('takes a newer snapshot', () => {
    const merged = mergeOptionsByVersion([row('a', 12, 7)], [row('a', 14, 9)])
    expect(merged).toEqual([row('a', 14, 9)])
  })

  it('takes the incoming row when versions are equal', () => {
    const incoming = row('a', 11, 6, 'renamed')
    const merged = mergeOptionsByVersion([row('a', 99, 6, 'old')], [incoming])
    expect(merged).toEqual([incoming])
    expect(merged[0]).toBe(incoming)
  })

  it('treats an incoming row without a version as the truth', () => {
    const incoming = row('a', 3)
    const merged = mergeOptionsByVersion([row('a', 20, 9)], [incoming])
    expect(merged).toEqual([{ id: 'a', label: 'label-a', count: 3 }])
    expect(merged[0]).toBe(incoming)
  })

  it('lets a versioned incoming row replace a current row without a version', () => {
    const merged = mergeOptionsByVersion([row('a', 50)], [row('a', 4, 0)])
    expect(merged).toEqual([row('a', 4, 0)])
  })

  it('adds new options and drops removed ones, following the incoming order', () => {
    const merged = mergeOptionsByVersion(
      [row('a', 10, 5), row('gone', 7, 3)],
      [row('new', 1, 1), row('a', 8, 4)]
    )
    expect(merged).toEqual([row('new', 1, 1), row('a', 10, 5)])
  })

  it('takes every other field from the incoming row, even when it keeps the newer count', () => {
    const merged = mergeOptionsByVersion(
      [{ ...row('a', 14, 9, 'old label'), extra: 'old' }],
      [{ ...row('a', 12, 7, 'new label'), extra: 'new' }]
    )
    expect(merged).toEqual([{ id: 'a', label: 'new label', count: 14, version: 9, extra: 'new' }])
  })

  it('accepts no previous snapshot', () => {
    const incoming = [row('a', 2, 1), row('b', 0)]
    expect(mergeOptionsByVersion(undefined, incoming)).toEqual(incoming)
    expect(mergeOptionsByVersion([], incoming)).toEqual(incoming)
  })

  it('merges each option on its own', () => {
    const merged = mergeOptionsByVersion(
      [row('a', 14, 9), row('b', 2, 2)],
      [row('a', 12, 7), row('b', 5, 4)]
    )
    expect(merged).toEqual([row('a', 14, 9), row('b', 5, 4)])
  })

  it('does not mutate its inputs', () => {
    const previous = [row('a', 14, 9)]
    const next = [row('a', 12, 7)]
    mergeOptionsByVersion(previous, next)
    expect(previous).toEqual([row('a', 14, 9)])
    expect(next).toEqual([row('a', 12, 7)])
  })
})
