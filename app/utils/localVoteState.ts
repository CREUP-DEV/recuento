import { getVoteShortcut } from '~~/shared/constants/voteOptions'

// Pure helpers for the local (offline) vote kept in localStorage. They import
// everything explicitly so they run without the Nuxt runtime.

export interface LocalVoteOption {
  id: string
  label: string
  color: string | null
  count: number
  shortcut: string | null
  canWin: boolean
}

export interface LocalVoteState {
  version: number
  name: string
  open: boolean
  options: LocalVoteOption[]
  history: string[]
  redoHistory: string[]
  minimumVotes: number | null
  maxWinners: number | null
}

export const LOCAL_VOTE_STATE_VERSION = 2

// Names older versions stored as the default; they are replaced by the
// translated default name.
const LEGACY_DEFAULT_NAMES: ReadonlySet<string> = new Set([
  'Votación local',
  'Votación temporal',
  'Temporary vote',
])

export function createLocalVoteDefaultState(name: string): LocalVoteState {
  return {
    version: LOCAL_VOTE_STATE_VERSION,
    name,
    open: false,
    options: [],
    history: [],
    redoHistory: [],
    minimumVotes: null,
    maxWinners: null,
  }
}

export function reassignLocalVoteShortcuts(options: LocalVoteOption[]) {
  options.forEach((option, index) => {
    option.shortcut = getVoteShortcut(index)
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseOption(value: unknown): LocalVoteOption | null {
  if (!isRecord(value)) return null

  const { id, label, color, count, canWin } = value

  if (typeof id !== 'string' || id === '' || typeof label !== 'string') return null
  if (typeof count !== 'number' || !Number.isFinite(count) || count < 0) return null

  return {
    id,
    label,
    color: typeof color === 'string' ? color : null,
    count,
    // Shortcuts are always reassigned by position afterwards.
    shortcut: null,
    canWin: typeof canWin === 'boolean' ? canWin : true,
  }
}

function parseHistory(value: unknown, optionIds: ReadonlySet<string>): string[] {
  if (!Array.isArray(value)) return []

  return value.filter(
    (optionId): optionId is string => typeof optionId === 'string' && optionIds.has(optionId)
  )
}

// The UI only stores whole numbers from 1 upwards (or null).
function parsePositiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 ? value : null
}

function parseState(raw: unknown, defaultName: string): LocalVoteState {
  const defaultState = createLocalVoteDefaultState(defaultName)

  if (!isRecord(raw)) return defaultState

  const options: LocalVoteOption[] = []
  const optionIds = new Set<string>()

  if (Array.isArray(raw.options)) {
    for (const entry of raw.options) {
      const option = parseOption(entry)

      // The first option with a given id wins.
      if (!option || optionIds.has(option.id)) continue

      optionIds.add(option.id)
      options.push(option)
    }
  }

  reassignLocalVoteShortcuts(options)

  const { name, open } = raw

  return {
    version: LOCAL_VOTE_STATE_VERSION,
    name:
      typeof name === 'string' && name !== '' && !LEGACY_DEFAULT_NAMES.has(name)
        ? name
        : defaultState.name,
    open: typeof open === 'boolean' ? open : defaultState.open,
    options,
    history: parseHistory(raw.history, optionIds),
    redoHistory: parseHistory(raw.redoHistory, optionIds),
    minimumVotes: parsePositiveInteger(raw.minimumVotes),
    maxWinners: parsePositiveInteger(raw.maxWinners),
  }
}

/**
 * Turns whatever was stored for the local vote into a valid state. Never
 * throws: corrupt entries are dropped and anything unusable falls back to the
 * default state named `defaultName`.
 */
export function parseLocalVoteState(raw: unknown, defaultName: string): LocalVoteState {
  try {
    return parseState(raw, defaultName)
  } catch {
    // For example a getter or proxy that throws while being read.
    return createLocalVoteDefaultState(defaultName)
  }
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * Serializer for `useLocalStorage`. Every read (page load and `storage`
 * events from other tabs) goes through `parseLocalVoteState`, so invalid JSON
 * or a corrupt state can never reach the page.
 */
export function createLocalVoteStateSerializer(defaultName: string) {
  return {
    read: (raw: string): LocalVoteState => parseLocalVoteState(parseJson(raw), defaultName),
    write: (value: LocalVoteState): string => JSON.stringify(value),
  }
}
