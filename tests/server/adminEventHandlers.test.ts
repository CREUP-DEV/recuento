import { defineEventHandler, type EventHandler } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '~~/server/db'
import { requireVoteInAdminScope } from '~~/server/utils/adminVoteScope'
import { deleteBannerFileIfUnused } from '~~/server/utils/bannerCleanup'
import createEvent from '~~/server/api/admin/events/index.post'
import listEvents from '~~/server/api/admin/events/index.get'
import patchEvent from '~~/server/api/admin/events/[id].patch'
import deleteEvent from '~~/server/api/admin/events/[id].delete'
import createVote from '~~/server/api/admin/events/[id]/votes/index.post'
import patchVote from '~~/server/api/admin/events/[id]/votes/[voteId].patch'
import { runWithMiddleware } from '../helpers/h3'

vi.mock('~~/server/db', () => ({
  db: { select: vi.fn(), update: vi.fn(), transaction: vi.fn() },
}))
vi.mock('~~/server/utils/sseManager', () => ({
  emitContentChanged: vi.fn(),
  emitVoteStatusChange: vi.fn(),
}))
vi.mock('~~/server/utils/auditLog', () => ({ writeAuditLog: vi.fn() }))
vi.mock('~~/server/utils/voteCountEmitter', () => ({ emitVoteCountUpdate: vi.fn() }))
// The event lookup runs for real against the mocked db; the vote scope is stubbed.
vi.mock('~~/server/utils/adminVoteScope', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/server/utils/adminVoteScope')>()),
  requireVoteInAdminScope: vi.fn(),
}))
vi.mock('~~/server/utils/bannerCleanup', () => ({ deleteBannerFileIfUnused: vi.fn() }))

const dbMock = vi.mocked(db)

/**
 * A stand-in for a Drizzle query builder: every method returns the builder
 * and awaiting it gives `result` (or rejects with it).
 */
function query(result: unknown, { reject = false } = {}): never {
  const builder: unknown = new Proxy(() => undefined, {
    get(_target, prop) {
      if (prop === 'then') {
        const settled = reject ? Promise.reject(result) : Promise.resolve(result)
        return settled.then.bind(settled)
      }
      return () => builder
    },
  })
  return builder as never
}

const pass = defineEventHandler(() => undefined)

function send(path: string, handler: EventHandler, method: string, body?: unknown) {
  return runWithMiddleware(pass, { [path]: handler }, { method, path: pathFor(path), body })
}

function pathFor(route: string) {
  return route.replace(':id', 'evt_1').replace(':voteId', 'vote_1')
}

const EVENT_ROW = {
  id: 'evt_1',
  name: 'Asamblea',
  slug: 'asamblea',
  banner: null,
  startDate: '2026-03-01 00:00:00+01',
  endDate: '2026-03-02 00:00:00+01',
  visible: true,
  order: 0,
}

const VOTE_ROW = { id: 'vote_1', eventId: 'evt_1', name: 'Votación', slug: 'votacion', open: false }

function pgUniqueViolation(constraint: string) {
  return Object.assign(new Error('duplicate key value violates unique constraint'), {
    code: '23505',
    constraint,
  })
}

// drizzle-orm wraps the driver error in a DrizzleQueryError.
function wrapped(cause: Error) {
  return Object.assign(new Error('Failed query'), { cause })
}

beforeEach(() => {
  dbMock.select.mockReset()
  dbMock.update.mockReset()
  dbMock.transaction.mockReset()
})

describe('duplicate slugs answer 409', () => {
  const eventSlug = pgUniqueViolation('idx_events_slug_unique_active')
  const voteSlug = pgUniqueViolation('idx_votes_event_slug_unique_active')

  const cases = [
    {
      name: 'event create',
      run: () =>
        send('/api/admin/events', createEvent, 'POST', {
          name: 'Asamblea',
          slug: 'asamblea',
          startDate: '2026-03-01',
          endDate: '2026-03-02',
        }),
      error: eventSlug,
      key: 'eventSlugTaken',
    },
    {
      name: 'event update',
      run: () => {
        dbMock.select.mockReturnValueOnce(query([EVENT_ROW]))
        return send('/api/admin/events/:id', patchEvent, 'PATCH', { slug: 'otra' })
      },
      error: eventSlug,
      key: 'eventSlugTaken',
    },
    {
      name: 'vote create',
      run: () => {
        dbMock.select.mockReturnValueOnce(query([{ id: 'evt_1' }]))
        return send('/api/admin/events/:id/votes', createVote, 'POST', {
          name: 'Votación',
          slug: 'votacion',
        })
      },
      error: voteSlug,
      key: 'voteSlugTaken',
    },
    {
      name: 'vote update',
      run: () => {
        vi.mocked(requireVoteInAdminScope).mockResolvedValueOnce(VOTE_ROW as never)
        return send('/api/admin/events/:id/votes/:voteId', patchVote, 'PATCH', { slug: 'otra' })
      },
      error: voteSlug,
      key: 'voteSlugTaken',
    },
  ]

  describe.each(cases)('$name', ({ run, error, key }) => {
    it.each([
      ['the driver error', error],
      ['the error wrapped by drizzle', wrapped(error)],
    ])('maps %s to 409 %s', async (_label, thrown) => {
      dbMock.transaction.mockRejectedValueOnce(thrown)
      const res = await run()
      expect(res.status).toBe(409)
      expect(res.json).toMatchObject({ statusCode: 409, data: { messageKey: key } })
    })

    it('leaves any other unique violation a 500', async () => {
      dbMock.transaction.mockRejectedValueOnce(wrapped(pgUniqueViolation('idx_other')))
      const res = await run()
      expect(res.status).toBe(500)
    })
  })
})

describe('slug regeneration on rename', () => {
  function fakeTx(updated: unknown) {
    return {
      execute: vi.fn(async () => []),
      query: {
        events: { findFirst: vi.fn(async () => undefined) },
        votes: { findFirst: vi.fn(async () => undefined) },
      },
      update: vi.fn(() => query([updated])),
    }
  }

  it('locks and updates an event inside one transaction', async () => {
    const tx = fakeTx({ ...EVENT_ROW, name: 'Pleno', slug: 'pleno' })
    dbMock.select.mockReturnValueOnce(query([EVENT_ROW]))
    dbMock.transaction.mockImplementationOnce(async (fn) => fn(tx as never))

    const res = await send('/api/admin/events/:id', patchEvent, 'PATCH', { name: 'Pleno' })

    expect(res.status).toBe(200)
    expect(tx.execute).toHaveBeenCalledTimes(1)
    expect(tx.query.events.findFirst).toHaveBeenCalled()
    expect(tx.update).toHaveBeenCalledTimes(1)
    expect(dbMock.update).not.toHaveBeenCalled()
  })

  // Deleted after the lookup: the update matches no row.
  it('answers 404 to an event PATCH that loses a race with its delete', async () => {
    const tx = { ...fakeTx(EVENT_ROW), update: vi.fn(() => query([])) }
    dbMock.select.mockReturnValueOnce(query([EVENT_ROW]))
    dbMock.transaction.mockImplementationOnce(async (fn) => fn(tx as never))

    const res = await send('/api/admin/events/:id', patchEvent, 'PATCH', { visible: true })

    expect(res.status).toBe(404)
    expect(res.json).toMatchObject({ data: { messageKey: 'eventNotFound' } })
  })

  it('locks and updates a vote inside one transaction', async () => {
    const tx = fakeTx({ ...VOTE_ROW, name: 'Otra', slug: 'otra' })
    vi.mocked(requireVoteInAdminScope).mockResolvedValueOnce(VOTE_ROW as never)
    dbMock.transaction.mockImplementationOnce(async (fn) => fn(tx as never))

    const res = await send('/api/admin/events/:id/votes/:voteId', patchVote, 'PATCH', {
      name: 'Otra',
    })

    expect(res.status).toBe(200)
    expect(tx.execute).toHaveBeenCalledTimes(1)
    expect(tx.query.votes.findFirst).toHaveBeenCalled()
    expect(tx.update).toHaveBeenCalledTimes(1)
    expect(dbMock.update).not.toHaveBeenCalled()
  })
})

describe('event banner removal', () => {
  const BANNER = '/banners/event-evt_1-0123456789ab.webp'

  it('removes the file only through the shared-use check', async () => {
    dbMock.select.mockReturnValueOnce(query([{ ...EVENT_ROW, banner: BANNER }]))
    dbMock.transaction.mockImplementationOnce(async (fn) =>
      fn({ update: vi.fn(() => query([{ ...EVENT_ROW, banner: null }])) } as never)
    )

    const res = await send('/api/admin/events/:id', patchEvent, 'PATCH', { banner: null })

    expect(res.status).toBe(200)
    expect(deleteBannerFileIfUnused).toHaveBeenCalledExactlyOnceWith(BANNER)
  })

  it("refuses to point an event at a stored file, which may be another event's", async () => {
    dbMock.select.mockReturnValueOnce(query([{ ...EVENT_ROW, banner: BANNER }]))

    const res = await send('/api/admin/events/:id', patchEvent, 'PATCH', {
      banner: '/banners/event-evt_2-0123456789ab.webp',
    })

    expect(res.status).toBe(400)
    expect(res.json).toMatchObject({ data: { messageKey: 'invalidBannerPath' } })
    expect(dbMock.transaction).not.toHaveBeenCalled()
    expect(deleteBannerFileIfUnused).not.toHaveBeenCalled()
  })
})

describe('event delete', () => {
  function deleteTx(updated: unknown[]) {
    return {
      execute: vi.fn(() => query([])),
      select: vi.fn(() => query([])),
      update: vi.fn().mockReturnValueOnce(query(updated)).mockReturnValue(query([])),
    }
  }

  it('answers 204 with no body', async () => {
    dbMock.transaction.mockImplementationOnce(async (fn) => fn(deleteTx([EVENT_ROW]) as never))

    const res = await send('/api/admin/events/:id', deleteEvent, 'DELETE')

    expect(res.status).toBe(204)
    expect(res.text).toBe('')
    expect(res.headers.get('content-type')).toBeNull()
  })

  it('still answers 404 for an unknown event', async () => {
    dbMock.transaction.mockImplementationOnce(async (fn) => fn(deleteTx([]) as never))

    const res = await send('/api/admin/events/:id', deleteEvent, 'DELETE')

    expect(res.status).toBe(404)
    expect(res.json).toMatchObject({ data: { messageKey: 'eventNotFound' } })
  })
})

describe('admin event list', () => {
  it('returns a vote count per event instead of the votes', async () => {
    dbMock.select
      .mockReturnValueOnce(query([EVENT_ROW, { ...EVENT_ROW, id: 'evt_2', slug: 'otra' }]))
      .mockReturnValueOnce(query([{ eventId: 'evt_1', votesCount: 3 }]))

    const res = await send('/api/admin/events', listEvents, 'GET')

    expect(res.status).toBe(200)
    const { data } = res.json as { data: Record<string, unknown>[] }
    expect(data.map((e) => [e.id, e.votesCount])).toEqual([
      ['evt_1', 3],
      ['evt_2', 0],
    ])
    expect(data[0]).not.toHaveProperty('votes')
    expect(dbMock.select).toHaveBeenCalledTimes(2)
  })

  it('skips the count query when there are no events', async () => {
    dbMock.select.mockReturnValueOnce(query([]))

    const res = await send('/api/admin/events', listEvents, 'GET')

    expect(res.json).toEqual({ data: [], meta: { total: 0 } })
    expect(dbMock.select).toHaveBeenCalledTimes(1)
  })
})
