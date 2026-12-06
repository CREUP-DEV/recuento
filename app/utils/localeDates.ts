import { APP_TIME_ZONE } from '~~/shared/constants/time'

// PostgreSQL's text form of a timestamptz: 'YYYY-MM-DD HH:MM[:SS[.fff]]+HH[:MM]'.
const PG_TIMESTAMPTZ_RE =
  /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)([+-]\d{2})(?::?(\d{2}))?$/

/**
 * Parses an API date: an ISO string, or PostgreSQL's timestamptz text form,
 * which not every browser parses (Safari rejects the space and the short
 * offset). Returns null for anything that is not a valid date.
 */
export function parseApiDate(value: string | Date | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value

  const pg = PG_TIMESTAMPTZ_RE.exec(value)
  const iso = pg ? `${pg[1]}T${pg[2]}${pg[3]}:${pg[4] ?? '00'}` : value
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? null : date
}

export type LocaleDateStyle = 'long' | 'short' | 'dateTime' | 'dateTimeShort'

const DATE_STYLE_OPTIONS: Record<LocaleDateStyle, Intl.DateTimeFormatOptions> = {
  long: { year: 'numeric', month: 'long', day: 'numeric' },
  short: { year: 'numeric', month: 'short', day: 'numeric' },
  dateTime: { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' },
  dateTimeShort: {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  },
}

function dateFormatter(languageTag: string, style: LocaleDateStyle) {
  return new Intl.DateTimeFormat(languageTag, {
    ...DATE_STYLE_OPTIONS[style],
    timeZone: APP_TIME_ZONE,
  })
}

/** A date in APP_TIME_ZONE, so SSR and the browser show the same day. */
export function formatLocaleDate(
  languageTag: string,
  value: string | Date | null | undefined,
  style: LocaleDateStyle = 'long'
): string {
  const date = parseApiDate(value)
  if (!date) return typeof value === 'string' ? value : ''
  return dateFormatter(languageTag, style).format(date)
}

/**
 * A date range with the shared parts written once ("1–3 de marzo de 2026"),
 * through Intl.DateTimeFormat#formatRange. A missing or equal end gives a
 * single date.
 */
export function formatLocaleDateRange(
  languageTag: string,
  start: string | Date | null | undefined,
  end: string | Date | null | undefined,
  style: LocaleDateStyle = 'long'
): string {
  const startDate = parseApiDate(start)
  const endDate = parseApiDate(end)
  if (!startDate) return endDate ? formatLocaleDate(languageTag, endDate, style) : ''
  if (!endDate || endDate.getTime() <= startDate.getTime()) {
    return formatLocaleDate(languageTag, startDate, style)
  }
  return dateFormatter(languageTag, style).formatRange(startDate, endDate)
}
