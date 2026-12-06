import { z } from 'zod'
import { isReservedEventSlug } from '#server-utils/slug'

function parseDateValue(value: string) {
  return new Date(value).getTime()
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
    banner: z
      .string()
      .regex(/^\/banners\/[\w-]+\.webp$/, 'invalidBannerPath')
      .nullable()
      .optional(),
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
