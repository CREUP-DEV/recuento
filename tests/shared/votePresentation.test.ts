import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_OPTION_COLORS } from '~~/shared/constants/voteOptions'
import {
  buildVoteResultsText,
  getDefaultOptionColor,
  getMobileOptionButtonStyle,
  getOptionDisplayColor,
  getOptionSuggestionLabels,
} from '~~/shared/utils/votePresentation'

const DARK_TEXT = '#111827'
const LIGHT_TEXT = '#ffffff'

describe('getDefaultOptionColor', () => {
  it.each([
    [0, DEFAULT_OPTION_COLORS[0]],
    [1, DEFAULT_OPTION_COLORS[1]],
    [3, DEFAULT_OPTION_COLORS[3]],
    [4, DEFAULT_OPTION_COLORS[0]],
    [9, DEFAULT_OPTION_COLORS[1]],
  ])('index %i gives %s (wraps around the palette)', (index, expected) => {
    expect(getDefaultOptionColor(index)).toBe(expected)
  })

  it('falls back to the first colour for a negative index', () => {
    expect(getDefaultOptionColor(-1)).toBe(DEFAULT_OPTION_COLORS[0])
  })
})

describe('getOptionDisplayColor', () => {
  it('keeps an explicit colour', () => {
    expect(getOptionDisplayColor('#123456', 2)).toBe('#123456')
  })

  it.each([null, undefined])(
    'uses the default colour for the index when the colour is %s',
    (color) => {
      expect(getOptionDisplayColor(color, 5)).toBe(DEFAULT_OPTION_COLORS[1])
    }
  )
})

describe('getMobileOptionButtonStyle', () => {
  it.each([
    ['#ffffff', DARK_TEXT],
    ['#000000', LIGHT_TEXT],
    ['#fff', DARK_TEXT],
    ['#000', LIGHT_TEXT],
    ['FFFFFF', DARK_TEXT],
    ['#bbbbbb', DARK_TEXT],
    ['#b9b9b9', LIGHT_TEXT],
    ['#ff0000', LIGHT_TEXT],
    // Pure green weighs 0.587 * 255 ~ 150, below the 186 cut.
    ['#00ff00', LIGHT_TEXT],
    ['#ffff00', DARK_TEXT],
    ['#0000ff', LIGHT_TEXT],
  ])('%s gets text colour %s', (color, text) => {
    expect(getMobileOptionButtonStyle(color)).toEqual({ backgroundColor: color, color: text })
  })

  it('expands short hex digit by digit', () => {
    // #ff0 is yellow (luminance ~226, dark text); reading it as #ff0000 would give white text.
    expect(getMobileOptionButtonStyle('#ff0').color).toBe(DARK_TEXT)
    // #bbb must become #bbbbbb (187, dark text); #b0b0b0 (176) would give white text.
    expect(getMobileOptionButtonStyle('#bbb').color).toBe(DARK_TEXT)
  })

  it.each([...DEFAULT_OPTION_COLORS])('default colour %s gets dark text', (color) => {
    expect(getMobileOptionButtonStyle(color).color).toBe(DARK_TEXT)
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
