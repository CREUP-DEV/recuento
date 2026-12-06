import { and, eq, ne, sql } from 'drizzle-orm'
import type { db } from '#db'
import { events, votes } from '#db/schema'
import { apiError } from './apiErrors'
import { isUniqueViolation } from './dbErrors'

type SlugExecutor = Pick<typeof db, 'execute' | 'query'>

// Lookups per slug: the base slug, then -2 .. -100.
const MAX_SLUG_ATTEMPTS = 100

const RESERVED_EVENT_SLUGS = new Set([
  'admin',
  'api',
  'banners',
  'en',
  'es',
  'events',
  'health',
  'local',
])

// Partial unique indexes on the active slugs (server/db/schema.ts).
const EVENT_SLUG_UNIQUE_INDEX = 'idx_events_slug_unique_active'
const VOTE_SLUG_UNIQUE_INDEX = 'idx_votes_event_slug_unique_active'

/** Whether a failed insert or update hit another active event's slug. */
export function isEventSlugConflict(error: unknown) {
  return isUniqueViolation(error, EVENT_SLUG_UNIQUE_INDEX)
}

/** Whether a failed insert or update hit another active vote's slug in the event. */
export function isVoteSlugConflict(error: unknown) {
  return isUniqueViolation(error, VOTE_SLUG_UNIQUE_INDEX)
}

export function isReservedEventSlug(slug: string): boolean {
  return RESERVED_EVENT_SLUGS.has(slug)
}

export function slugify(value: string): string {
  return (
    value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, '')
      .replace(/\s+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80)
      // The cut can land right after a hyphen.
      .replace(/-$/, '')
  )
}

export async function generateEventSlug(name: string, executor: SlugExecutor, excludeId?: string) {
  const baseSlug = slugify(name) || 'event'
  await executor.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`event:${baseSlug}`}))`)

  for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt++) {
    const candidate = attempt === 1 ? baseSlug : `${baseSlug}-${attempt}`
    const existing = await executor.query.events.findFirst({
      where: excludeId
        ? and(
            eq(events.slug, candidate),
            ne(events.id, excludeId),
            sql`${events.deletedAt} IS NULL`
          )
        : and(eq(events.slug, candidate), sql`${events.deletedAt} IS NULL`),
    })

    if (!existing && !isReservedEventSlug(candidate)) return candidate
  }

  throw apiError(500, 'slugGenerationFailed')
}

export async function generateVoteSlug(
  name: string,
  eventId: string,
  executor: SlugExecutor,
  excludeId?: string
) {
  const baseSlug = slugify(name) || 'vote'
  await executor.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`vote:${eventId}:${baseSlug}`}))`
  )

  for (let attempt = 1; attempt <= MAX_SLUG_ATTEMPTS; attempt++) {
    const candidate = attempt === 1 ? baseSlug : `${baseSlug}-${attempt}`
    const existing = await executor.query.votes.findFirst({
      where: excludeId
        ? and(
            eq(votes.eventId, eventId),
            eq(votes.slug, candidate),
            ne(votes.id, excludeId),
            sql`${votes.deletedAt} IS NULL`
          )
        : and(
            eq(votes.eventId, eventId),
            eq(votes.slug, candidate),
            sql`${votes.deletedAt} IS NULL`
          ),
    })

    if (!existing) return candidate
  }

  throw apiError(500, 'slugGenerationFailed')
}
