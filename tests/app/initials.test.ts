import { describe, expect, it } from 'vitest'
import { getInitials, getOptionButtonText } from '@/utils/initials'

describe('getInitials', () => {
  it.each([
    ['Mary Garcia', 'MG'],
    ['admin@creup.es', 'AD'],
    ['Juan', 'JU'],
    ['  a favor  ', 'AF'],
    ['Abstención', 'AB'],
    ['', '?'],
    ['   ', '?'],
  ])('%j gives %s', (source, expected) => {
    expect(getInitials(source)).toBe(expected)
  })

  it('never splits an emoji in half', () => {
    expect(getInitials('👍 Sí')).toBe('👍S')
    expect(getInitials('🗳️')).toBe('🗳️')
  })
})

describe('getOptionButtonText', () => {
  it('shows the keyboard shortcut when the option has one', () => {
    expect(getOptionButtonText({ shortcut: '3', label: 'En contra' })).toBe('3')
  })

  it('falls back to the label initials past the ninth option (no shortcut)', () => {
    expect(getOptionButtonText({ shortcut: null, label: 'Voto nulo' })).toBe('VN')
    expect(getOptionButtonText({ shortcut: undefined, label: 'Abstención' })).toBe('AB')
  })

  it('shows ? only when there is neither a shortcut nor a label', () => {
    expect(getOptionButtonText({ shortcut: null, label: '' })).toBe('?')
  })
})
