import { describe, expect, it } from 'vitest'
import { SUGGESTED_OPTION_LABEL_KEYS, countsByDefault } from '~~/shared/constants/voteOptions'
import en from '../../i18n/locales/en.json'
import es from '../../i18n/locales/es.json'

describe('countsByDefault', () => {
  const nonCounting = new Set(['blank', 'abstention', 'invalid'])

  // The panel offers these labels: a new or reworded one must stay covered.
  it.each([
    ['es', es],
    ['en', en],
  ])('knows every suggested label of %s', (_locale, messages) => {
    const labels = messages.voteOptions.suggestions
    for (const key of SUGGESTED_OPTION_LABEL_KEYS.flat()) {
      expect(countsByDefault(labels[key]), labels[key]).toBe(!nonCounting.has(key))
    }
  })

  it('ignores case, accents and spaces', () => {
    expect(countsByDefault('  EN   BLANCO ')).toBe(false)
    expect(countsByDefault('abstencion')).toBe(false)
    expect(countsByDefault('ABSTENCIÓN')).toBe(false)
  })

  it('leaves labels that only contain one of the words alone', () => {
    expect(countsByDefault('Candidatura Blanco')).toBe(true)
    expect(countsByDefault('Anular el acuerdo')).toBe(true)
  })
})
