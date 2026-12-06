import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_OPTION_COLORS } from '~~/shared/constants/voteOptions'
import {
  buildVoteResultsText,
  getContrastRatio,
  getDefaultOptionColor,
  getMobileOptionButtonStyle,
  getOptionDisplayColor,
  getOptionSuggestionLabels,
  getRelativeLuminance,
} from '~~/shared/utils/votePresentation'

const DARK_TEXT = '#111827'
const LIGHT_TEXT = '#ffffff'

describe('getDefaultOptionColor', () => {
  const size = DEFAULT_OPTION_COLORS.length

  it.each([0, 1, 3, 4, 7, size, size + 1, 2 * size + 3])(
    'index %i wraps around the palette',
    (index) => {
      expect(getDefaultOptionColor(index)).toBe(DEFAULT_OPTION_COLORS[index % size])
    }
  )

  it('falls back to the first colour for a negative index', () => {
    expect(getDefaultOptionColor(-1)).toBe(DEFAULT_OPTION_COLORS[0])
  })
})

describe('DEFAULT_OPTION_COLORS', () => {
  it('keeps the first four colours in place (null colours are picked by index)', () => {
    expect(DEFAULT_OPTION_COLORS.slice(0, 4)).toEqual(['#86efac', '#fca5a5', '#fde68a', '#93c5fd'])
  })

  it('has at least 8 distinct colours, so the 5th option no longer repeats the 1st', () => {
    expect(DEFAULT_OPTION_COLORS.length).toBeGreaterThanOrEqual(8)
    expect(new Set(DEFAULT_OPTION_COLORS.map((color) => color.toLowerCase())).size).toBe(
      DEFAULT_OPTION_COLORS.length
    )
  })
})

describe('getOptionDisplayColor', () => {
  it('keeps an explicit colour', () => {
    expect(getOptionDisplayColor('#123456', 2)).toBe('#123456')
  })

  it.each([null, undefined])(
    'uses the default colour for the index when the colour is %s',
    (color) => {
      expect(getOptionDisplayColor(color, 5)).toBe(
        DEFAULT_OPTION_COLORS[5 % DEFAULT_OPTION_COLORS.length]
      )
    }
  )
})

describe('getRelativeLuminance and getContrastRatio', () => {
  it('follows the WCAG 2 definitions', () => {
    expect(getRelativeLuminance('#ffffff')).toBeCloseTo(1, 5)
    expect(getRelativeLuminance('#000000')).toBeCloseTo(0, 5)
    expect(getRelativeLuminance('#ff0000')).toBeCloseTo(0.2126, 4)
    expect(getRelativeLuminance('#00ff00')).toBeCloseTo(0.7152, 4)
    expect(getRelativeLuminance('#0000ff')).toBeCloseTo(0.0722, 4)
    expect(getContrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5)
    expect(getContrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(getContrastRatio('#777777', '#777777')).toBeCloseTo(1, 5)
  })

  it('returns null for something that is not a hex colour', () => {
    expect(getRelativeLuminance('red')).toBeNull()
    expect(getRelativeLuminance('#12345')).toBeNull()
    expect(getContrastRatio('nope', '#ffffff')).toBeNull()
  })
})

describe('getMobileOptionButtonStyle', () => {
  it.each([
    ['#ffffff', DARK_TEXT],
    ['#000000', LIGHT_TEXT],
    ['#fff', DARK_TEXT],
    ['#000', LIGHT_TEXT],
    ['FFFFFF', DARK_TEXT],
    ['#ffff00', DARK_TEXT],
    ['#0000ff', LIGHT_TEXT],
    // Pastel and dark picks.
    ['#fde68a', DARK_TEXT],
    ['#1e3a8a', LIGHT_TEXT],
    ['#5b21b6', LIGHT_TEXT],
    // The old YIQ test (cut at 186) gave white text on these, which fails
    // 4.5:1; WCAG luminance picks the dark text, the higher contrast.
    ['#b9b9b9', DARK_TEXT],
    ['#ff0000', DARK_TEXT],
    ['#00ff00', DARK_TEXT],
    ['#ef4444', DARK_TEXT],
    ['#22c55e', DARK_TEXT],
    // Mid grey just below the crossover still takes white.
    ['#767676', LIGHT_TEXT],
  ])('%s gets text colour %s', (color, text) => {
    expect(getMobileOptionButtonStyle(color)).toEqual({ backgroundColor: color, color: text })
  })

  it('always picks the text colour with the higher contrast', () => {
    for (const color of ['#86efac', '#ef4444', '#3b82f6', '#a855f7', '#f97316', '#0f766e']) {
      const { color: text } = getMobileOptionButtonStyle(color)
      const other = text === DARK_TEXT ? LIGHT_TEXT : DARK_TEXT
      expect(getContrastRatio(color, text)!).toBeGreaterThanOrEqual(getContrastRatio(color, other)!)
    }
  })

  it('expands short hex digit by digit', () => {
    // Read without expansion these would be unreadable and fall back to dark text.
    expect(getMobileOptionButtonStyle('#00f').color).toBe(LIGHT_TEXT)
    expect(getMobileOptionButtonStyle('#808').color).toBe(LIGHT_TEXT)
    expect(getMobileOptionButtonStyle('#ff0').color).toBe(DARK_TEXT)
  })

  it('falls back to dark text for an unreadable colour', () => {
    expect(getMobileOptionButtonStyle('not-a-colour')).toEqual({
      backgroundColor: 'not-a-colour',
      color: DARK_TEXT,
    })
  })

  it.each([...DEFAULT_OPTION_COLORS])('default colour %s reaches 4.5:1 with its text', (color) => {
    const { color: text } = getMobileOptionButtonStyle(color)
    expect(getContrastRatio(color, text)!).toBeGreaterThanOrEqual(4.5)
  })
})

describe('buildVoteResultsText', () => {
  it('lists the vote, the total and each option with its emoji', () => {
    const text = buildVoteResultsText('Presupuesto', 'Total', 12, [
      { label: 'A favor', count: 7 },
      { label: 'En contra', count: 4, color: '#ff0000' },
      { label: 'Abstención', count: 1, color: null },
    ])
    expect(text).toBe(
      [
        '\u{1F5F3}\u{FE0F} Presupuesto',
        '\u{1F4CA} Total: 12',
        '\u{1F7E9} A favor: 7',
        '\u{1F7E5} En contra: 4',
        '\u{2B1C} Abstención: 1',
      ].join('\n')
    )
  })

  it('gives only the header lines when there are no options', () => {
    expect(buildVoteResultsText('V', 'Total', 0, [])).toBe(
      '\u{1F5F3}\u{FE0F} V\n\u{1F4CA} Total: 0'
    )
  })

  it('uses the fallback emoji past the eighth option', () => {
    const options = Array.from({ length: 10 }, (_, i) => ({ label: `O${i + 1}`, count: i }))
    const lines = buildVoteResultsText('V', 'Total', 45, options).split('\n')
    expect(lines).toHaveLength(12)
    expect(lines[9]).toBe('\u{1F7EB} O8: 7')
    expect(lines[10]).toBe('\u{1F539} O9: 8')
    expect(lines[11]).toBe('\u{1F539} O10: 9')
  })
})

describe('getOptionSuggestionLabels', () => {
  it('translates each key under voteOptions.suggestions', () => {
    const t = vi.fn((key: string) => `<${key}>`)
    expect(getOptionSuggestionLabels(t, ['inFavor', 'yes'])).toEqual([
      '<voteOptions.suggestions.inFavor>',
      '<voteOptions.suggestions.yes>',
    ])
    expect(t).toHaveBeenCalledTimes(2)
  })

  it('returns an empty list when there are no keys', () => {
    const t = vi.fn((key: string) => key)
    expect(getOptionSuggestionLabels(t, undefined)).toEqual([])
    expect(t).not.toHaveBeenCalled()
  })
})
