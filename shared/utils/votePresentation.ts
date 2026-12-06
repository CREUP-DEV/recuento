import { DEFAULT_OPTION_COLORS } from '~~/shared/constants/voteOptions'

export interface VoteResultOption {
  label: string
  count: number
  color?: string | null
}

const RESULT_EMOJIS = ['🟩', '🟥', '⬜', '🟦', '🟨', '🟪', '🟧', '🟫'] as const

export function getDefaultOptionColor(index: number) {
  return DEFAULT_OPTION_COLORS[index % DEFAULT_OPTION_COLORS.length] ?? DEFAULT_OPTION_COLORS[0]
}

export function getOptionDisplayColor(color: string | null | undefined, index: number) {
  return color ?? getDefaultOptionColor(index)
}

const DARK_TEXT = '#111827'
const LIGHT_TEXT = '#ffffff'
const HEX_COLOR_RE = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i

function toLinearChannel(value: number) {
  const channel = value / 255
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

/** WCAG 2 relative luminance of a #rgb / #rrggbb colour, or null if it is not one. */
export function getRelativeLuminance(color: string) {
  const match = HEX_COLOR_RE.exec(color.trim())
  if (!match?.[1]) return null
  const hex =
    match[1].length === 3
      ? match[1]
          .split('')
          .map((digit) => `${digit}${digit}`)
          .join('')
      : match[1]

  const red = toLinearChannel(parseInt(hex.slice(0, 2), 16))
  const green = toLinearChannel(parseInt(hex.slice(2, 4), 16))
  const blue = toLinearChannel(parseInt(hex.slice(4, 6), 16))
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

/** WCAG 2 contrast ratio (1 to 21) between two hex colours, or null if either is not one. */
export function getContrastRatio(first: string, second: string) {
  const a = getRelativeLuminance(first)
  const b = getRelativeLuminance(second)
  if (a === null || b === null) return null
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

// Text on an option-coloured button: whichever of dark or white contrasts more.
export function getMobileOptionButtonStyle(color: string) {
  const darkContrast = getContrastRatio(color, DARK_TEXT)
  const lightContrast = getContrastRatio(color, LIGHT_TEXT)
  const useLight = darkContrast !== null && lightContrast !== null && lightContrast > darkContrast

  return {
    backgroundColor: color,
    color: useLight ? LIGHT_TEXT : DARK_TEXT,
  }
}

export function buildVoteResultsText(
  voteName: string,
  totalLabel: string,
  totalVotes: number,
  options: VoteResultOption[]
) {
  return [
    `🗳️ ${voteName}`,
    `📊 ${totalLabel}: ${totalVotes}`,
    ...options.map((option, index) => {
      const emoji = RESULT_EMOJIS[index] ?? '🔹'

      return `${emoji} ${option.label}: ${option.count}`
    }),
  ].join('\n')
}

export function getOptionSuggestionLabels(
  t: (key: string) => string,
  keys: readonly string[] | undefined
) {
  return (keys ?? []).map((key) => t(`voteOptions.suggestions.${key}`))
}
