import { describe, expect, it } from 'vitest'
import { getVoteShortcut } from '~~/shared/constants/voteOptions'
import { getDefaultOptionColor } from '~~/shared/utils/votePresentation'
import {
  collectDefaultColorOverrides,
  moveVoteOption,
  withReassignedVoteShortcuts,
} from '@/utils/optionOrder'

const options = [
  { id: 'a', color: null, shortcut: 'x', canWin: true },
  { id: 'b', color: '#123456', shortcut: null, canWin: false },
  { id: 'c', color: null, shortcut: null, canWin: true },
]

describe('withReassignedVoteShortcuts', () => {
  it('gives each option the shortcut of its position without touching the input', () => {
    const result = withReassignedVoteShortcuts(options)
    expect(result.map((o) => o.shortcut)).toEqual([0, 1, 2].map(getVoteShortcut))
    expect(result[1]).toMatchObject({ id: 'b', color: '#123456', canWin: false })
    expect(result[0]).not.toBe(options[0])
    expect(options[0]!.shortcut).toBe('x')
  })
})

describe('collectDefaultColorOverrides', () => {
  it('records the positional default of colourless options only', () => {
    expect(collectDefaultColorOverrides(options)).toEqual({
      a: getDefaultOptionColor(0),
      c: getDefaultOptionColor(2),
    })
  })
})

describe('moveVoteOption', () => {
  it('moves the option, keeps the colours shown and reassigns shortcuts', () => {
    const result = moveVoteOption(options, 2, 0)
    expect(result).not.toBeNull()
    expect(result!.options.map((o) => o.id)).toEqual(['c', 'a', 'b'])
    expect(result!.options.map((o) => o.color)).toEqual([
      getDefaultOptionColor(2),
      getDefaultOptionColor(0),
      '#123456',
    ])
    expect(result!.options.map((o) => o.shortcut)).toEqual([0, 1, 2].map(getVoteShortcut))
    expect(result!.colorOverrides).toEqual(collectDefaultColorOverrides(options))
    // The input is left as it was.
    expect(options.map((o) => o.id)).toEqual(['a', 'b', 'c'])
    expect(options[0]!.color).toBeNull()
  })

  it('returns null when an index is out of range', () => {
    expect(moveVoteOption(options, 0, -1)).toBeNull()
    expect(moveVoteOption(options, 2, 3)).toBeNull()
    expect(moveVoteOption(options, 3, 0)).toBeNull()
    expect(moveVoteOption([], 0, 0)).toBeNull()
  })
})
