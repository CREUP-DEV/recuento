import { getVoteShortcut } from '~~/shared/constants/voteOptions'
import { getDefaultOptionColor } from '~~/shared/utils/votePresentation'

interface OrderedOption {
  id: string
  color: string | null
  shortcut: string | null
}

/** Copies of the options with the shortcut of their new position. */
export function withReassignedVoteShortcuts<T extends OrderedOption>(options: readonly T[]): T[] {
  return options.map((option, index) => ({ ...option, shortcut: getVoteShortcut(index) }))
}

/**
 * The colour each colourless option shows at its current position. A reorder
 * stores it, so moving an option does not change its colour.
 */
export function collectDefaultColorOverrides(options: readonly OrderedOption[]) {
  const overrides: Record<string, string> = {}
  options.forEach((option, index) => {
    if (option.color === null) overrides[option.id] = getDefaultOptionColor(index)
  })
  return overrides
}

/**
 * Moves the option at `fromIndex` to `toIndex` (the move up/down buttons):
 * colourless options keep the colour they show now and every option gets the
 * shortcut of its new position. Null when either index is out of range.
 */
export function moveVoteOption<T extends OrderedOption>(
  options: readonly T[],
  fromIndex: number,
  toIndex: number
): { options: T[]; colorOverrides: Record<string, string> } | null {
  if (toIndex < 0 || toIndex >= options.length) return null
  if (fromIndex < 0 || fromIndex >= options.length) return null
  const colorOverrides = collectDefaultColorOverrides(options)
  const reordered = options.map((option) => ({
    ...option,
    color: colorOverrides[option.id] ?? option.color,
  }))
  const [moved] = reordered.splice(fromIndex, 1)
  if (!moved) return null
  reordered.splice(toIndex, 0, moved)
  return { options: withReassignedVoteShortcuts(reordered), colorOverrides }
}
