// Options without a colour take one by position (index modulo the length), so
// keep the order and add new colours at the end. Growing the list still moves
// colourless options at index >= the old length (4) to a new colour;
// app/utils/optionColorDefaults.ts keeps recognising the old cycled default.
// All are light enough for dark text (4.5:1).
export const DEFAULT_OPTION_COLORS = [
  '#86efac', // green
  '#fca5a5', // red
  '#fde68a', // yellow
  '#93c5fd', // blue
  '#f9a8d4', // pink
  '#c4b5fd', // violet, 🟪 in the copied results
  '#fdba74', // orange, 🟧 in the copied results
  '#5eead4', // teal
] as const

export const VOTE_SHORTCUTS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const

export const SUGGESTED_OPTION_LABEL_KEYS = [
  ['inFavor', 'yes'],
  ['against', 'no'],
  ['blank', 'abstention'],
  ['invalid'],
] as const

// Labels of the options that record a ballot without choosing anything, in the
// languages of the app: accents, case and spaces do not matter. An option
// created with one of them does not count towards the result unless the
// request says otherwise.
const NON_COUNTING_LABELS: ReadonlySet<string> = new Set([
  // Spanish
  'blanco',
  'en blanco',
  'voto en blanco',
  'votos en blanco',
  'abstencion',
  'abstenciones',
  'nulo',
  'nulos',
  'voto nulo',
  'votos nulos',
  // English
  'blank',
  'blank vote',
  'blank votes',
  'abstain',
  'abstention',
  'abstentions',
  'invalid',
  'invalid vote',
  'invalid votes',
])

/** Whether a new option with this label counts towards the result by default. */
export function countsByDefault(label: string) {
  const normalized = label
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
  return !NON_COUNTING_LABELS.has(normalized)
}

export function getVoteShortcut(index: number) {
  return VOTE_SHORTCUTS[index] ?? null
}
