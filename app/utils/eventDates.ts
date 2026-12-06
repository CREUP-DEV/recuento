// PostgreSQL sends event dates as 'YYYY-MM-DD HH:MM:SS+TZ' in the database
// session time zone (Europe/Madrid by default, see server/db/index.ts), the
// zone the date was entered in.
const PG_TIMESTAMP_RE =
  /^(\d{4}-\d{2}-\d{2})(?: \d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:[+-]\d{2}(?::?\d{2})?)?)?$/

function pad(value: number) {
  return String(value).padStart(2, '0')
}

/**
 * The calendar date of an event timestamp, as 'YYYY-MM-DD' for the date picker.
 *
 * Never through toISOString(): that is the UTC date, so in Spain an event that
 * starts at midnight showed the day before, and saving the form stored it.
 */
export function toEventDateInput(timestamp: string | null | undefined): string {
  if (!timestamp) return ''

  const stored = PG_TIMESTAMP_RE.exec(timestamp)
  if (stored) return stored[1] ?? ''

  // Any other format (an ISO string with T): the date in the browser's zone.
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}
