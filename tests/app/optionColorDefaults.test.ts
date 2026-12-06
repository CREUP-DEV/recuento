import { describe, expect, it } from 'vitest'
import { DEFAULT_OPTION_COLORS } from '~~/shared/constants/voteOptions'
import { getDefaultOptionColor } from '~~/shared/utils/votePresentation'
import { isDefaultOptionColorAt, LEGACY_OPTION_COLORS } from '@/utils/optionColorDefaults'

describe('isDefaultOptionColorAt', () => {
  it('treats no colour and the current default as default', () => {
    expect(isDefaultOptionColorAt(null, 5)).toBe(true)
    expect(isDefaultOptionColorAt(undefined, 5)).toBe(true)
    for (let index = 0; index < DEFAULT_OPTION_COLORS.length * 2; index++) {
      expect(isDefaultOptionColorAt(getDefaultOptionColor(index), index), `index ${index}`).toBe(
        true
      )
    }
  })

  // Options created with the four-colour palette stored LEGACY[order % 4]:
  // index 4 holds green, not the pink the longer palette gives it now.
  it('treats the colour the four-colour palette stored as default', () => {
    expect(isDefaultOptionColorAt('#86efac', 4)).toBe(true)
    expect(isDefaultOptionColorAt('#fca5a5', 5)).toBe(true)
    expect(isDefaultOptionColorAt('#fde68a', 6)).toBe(true)
    expect(isDefaultOptionColorAt('#93c5fd', 7)).toBe(true)
    expect(isDefaultOptionColorAt('#86EFAC', 4)).toBe(true)
  })

  it('treats any other colour as custom', () => {
    expect(isDefaultOptionColorAt('#fca5a5', 4)).toBe(false)
    expect(isDefaultOptionColorAt('#123456', 0)).toBe(false)
    expect(isDefaultOptionColorAt('#f9a8d4', 0)).toBe(false)
  })

  it('keeps the legacy palette as the head of the current one', () => {
    expect(DEFAULT_OPTION_COLORS.slice(0, LEGACY_OPTION_COLORS.length)).toEqual([
      ...LEGACY_OPTION_COLORS,
    ])
  })
})
