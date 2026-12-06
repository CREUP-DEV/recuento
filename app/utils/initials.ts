// Code points, not UTF-16 units, so an emoji is never cut in half.
function firstChars(word: string, count: number) {
  return Array.from(word).slice(0, count).join('')
}

/**
 * Returns up to 2 uppercase initials from a name or email string.
 * Examples:
 *   "Mary Garcia" -> "MG"
 *   "admin@creup.es" → "AD"
 *   "Juan" → "JU"
 */
export function getInitials(source: string): string {
  const trimmed = source.trim()
  if (!trimmed) return '?'

  // If it looks like an email, use the first 2 chars of the local part
  if (trimmed.includes('@')) {
    const [localPart = ''] = trimmed.split('@')
    return firstChars(localPart, 2).toUpperCase() || '?'
  }

  const words = trimmed.split(/\s+/).filter(Boolean)
  if (words.length === 1) {
    return firstChars(words[0] ?? '', 2).toUpperCase() || '?'
  }

  const firstInitial = firstChars(words[0] ?? '', 1)
  const secondInitial = firstChars(words[1] ?? '', 1)
  return (firstInitial + secondInitial).toUpperCase() || '?'
}

/**
 * Text on a mobile counter button: the option's keyboard shortcut, or the
 * initials of its label once shortcuts run out (from the 10th option).
 */
export function getOptionButtonText(option: { shortcut?: string | null; label: string }) {
  return option.shortcut ?? getInitials(option.label)
}
