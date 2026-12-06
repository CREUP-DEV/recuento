import { z } from 'zod'
import { APP_TIME_ZONE } from '~~/shared/constants/time'
import { isReservedEventSlug } from '#server-utils/slug'

// Naive values (what the forms send) and the timestamps PostgreSQL returns
// for stored events ('2026-03-01 00:00:00+01', or ISO with Z or an offset).
const DATE_VALUE_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(Z|[+-]\d{2}(?::?\d{2})?)?$/

const zoneFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: APP_TIME_ZONE,
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

// How far APP_TIME_ZONE's wall clock is ahead of UTC at `epochMs`.
function zoneOffsetMs(epochMs: number) {
  const parts: Record<string, number> = {}
  for (const { type, value } of zoneFormatter.formatToParts(epochMs)) parts[type] = Number(value)
  const wallClock = Date.UTC(
    parts.year ?? 0,
    (parts.month ?? 1) - 1,
    parts.day ?? 1,
    parts.hour ?? 0,
    parts.minute ?? 0,
    parts.second ?? 0
  )
  return wallClock - Math.floor(epochMs / 1000) * 1000
}

function offsetMs(offset: string) {
  if (offset === 'Z') return 0
  const sign = offset.startsWith('-') ? -1 : 1
  const digits = offset.slice(1).replace(':', '')
  return sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || 0)) * 60_000
}

/**
 * The instant a date value stands for, independent of the process TZ: a value
 * with an offset is that instant; a naive one is wall-clock time in
 * APP_TIME_ZONE, the PostgreSQL session zone that stores it.
 */
function parseDateValue(value: string) {
  const match = DATE_VALUE_RE.exec(value)
  if (!match) return Number.NaN

  const [, year, month, day, hour = '0', minute = '0', second = '0', offset] = match
  const wallClock = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second)
  )
  if (offset) return wallClock - offsetMs(offset)

  // The zone's offset at the guess, re-checked once at the result for a
  // value near a DST change.
  const firstGuess = wallClock - zoneOffsetMs(wallClock)
  return wallClock - zoneOffsetMs(firstGuess)
}

function hasValidDateRange(startDate: string, endDate: string) {
  const startTime = parseDateValue(startDate)
  const endTime = parseDateValue(endDate)

  if (Number.isNaN(startTime) || Number.isNaN(endTime)) {
    return false
  }

  return startTime <= endTime
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/

function daysInMonth(year: number, month: number) {
  if (month === 2) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
    return leap ? 29 : 28
  }
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

// The regex only checks the shape; new Date would roll 2026-02-30 over to
// March 2 and T24:00 to the next day instead of rejecting them.
function isRealDate(value: string) {
  const match = DATE_RE.exec(value)
  if (!match) return false

  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match
    .slice(1)
    .map((part) => Number(part ?? 0))

  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= daysInMonth(year, month) &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59
  )
}

const dateString = z
  .string()
  .regex(DATE_RE, 'invalidDateFormat')
  .refine(isRealDate, 'invalidDateFormat')

const slugField = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .regex(/^[a-z0-9-]+$/, 'invalidSlug')
  .refine((slug) => !isReservedEventSlug(slug), 'invalidSlug')

export const createEventSchema = z
  .object({
    name: z.string().min(1).max(500),
    slug: slugField.optional(),
    startDate: dateString,
    endDate: dateString,
    visible: z.boolean().optional().default(true),
  })
  .refine((data) => hasValidDateRange(data.startDate, data.endDate), {
    message: 'invalidDateRange',
    path: ['endDate'],
  })

export const updateEventSchema = z
  .object({
    name: z.string().min(1).max(500).optional(),
    slug: slugField.optional(),
    startDate: dateString.optional(),
    endDate: dateString.optional(),
    visible: z.boolean().optional(),
    // Only removal: a new banner is uploaded (banner.post.ts), never pointed
    // at an existing file, which could belong to another event.
    banner: z.null('invalidBannerPath').optional(),
  })
  .refine(
    (data) => {
      if (data.startDate && data.endDate) return hasValidDateRange(data.startDate, data.endDate)
      return true
    },
    {
      message: 'invalidDateRange',
      path: ['endDate'],
    }
  )

export function validateEventDateRange(startDate: string, endDate: string) {
  return hasValidDateRange(startDate, endDate)
}
