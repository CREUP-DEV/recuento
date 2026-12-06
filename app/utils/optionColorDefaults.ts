import { getDefaultOptionColor } from '~~/shared/utils/votePresentation'

/**
 * The default palette before it grew from four colours to eight. New options
 * store their default colour, and the old ones were picked as
 * LEGACY_OPTION_COLORS[order % 4], so an option created then at index 4 or
 * later holds a colour that no longer matches its default by index.
 */
export const LEGACY_OPTION_COLORS = ['#86efac', '#fca5a5', '#fde68a', '#93c5fd'] as const

/**
 * Whether `color` is a default for the option at `index`: the current one or
 * the one the four-colour palette gave it. The reset-colour control hides for
 * both, so resetting never recolours an option that was never customised.
 */
export function isDefaultOptionColorAt(color: string | null | undefined, index: number) {
  if (!color) return true
  const normalized = color.toLowerCase()
  return (
    normalized === getDefaultOptionColor(index).toLowerCase() ||
    normalized === LEGACY_OPTION_COLORS[index % LEGACY_OPTION_COLORS.length]
  )
}
