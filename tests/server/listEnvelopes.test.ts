import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '~~/server/db'
import listAdminEvents from '~~/server/api/admin/events/index.get'
import listPublicEvents from '~~/server/api/events/index.get'
import type { AdminEventListItemDto, ApiListResponse, PublicEventDto } from '~~/shared/types/api'
import { runHandler } from '../helpers/h3'

vi.mock('~~/server/db', () => ({ db: { select: vi.fn() } }))

const dbMock = vi.mocked(db)

/** A Drizzle query builder stand-in: every method chains, awaiting gives `result`. */
function query(result: unknown): never {
  const builder: unknown = new Proxy(() => undefined, {
    get(_target, prop) {
      if (prop === 'then') {
        const settled = Promise.resolve(result)
        return settled.then.bind(settled)
      }
      return () => builder
    },
  })
  return builder as never
}

function eventRow(id: string) {
  return {
    id,
    name: `Event ${id}`,
    slug: id,
    banner: null,
    startDate: '2026-03-01 00:00:00+01',
    endDate: '2026-03-02 00:00:00+01',
    visible: true,
    order: 0,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    deletedAt: null,
  }
}

beforeEach(() => {
  dbMock.select.mockReset()
})

// AGENTS.md: lists answer { data, meta }.
describe('list envelopes', () => {
  it('GET /api/events answers { data, meta: { total } }', async () => {
    dbMock.select.mockReturnValueOnce(query([eventRow('evt_1'), eventRow('evt_2')]))

    const res = await runHandler(listPublicEvents, { path: '/api/events' })

    expect(res.status).toBe(200)
    const body = res.json as ApiListResponse<PublicEventDto>
    expect(body.meta).toEqual({ total: 2 })
    expect(body.data.map((event) => event.id)).toEqual(['evt_1', 'evt_2'])
    // Still the public DTO: no admin-only fields.
    expect(body.data[0]).not.toHaveProperty('visible')
  })

  it('GET /api/events answers total 0 for an empty list', async () => {
    dbMock.select.mockReturnValueOnce(query([]))

    const res = await runHandler(listPublicEvents, { path: '/api/events' })

    expect(res.json).toEqual({ data: [], meta: { total: 0 } })
  })

  it('GET /api/admin/events answers { data, meta: { total } }', async () => {
    dbMock.select
      .mockReturnValueOnce(query([eventRow('evt_1'), eventRow('evt_2'), eventRow('evt_3')]))
      .mockReturnValueOnce(query([{ eventId: 'evt_2', votesCount: 4 }]))

    const res = await runHandler(listAdminEvents, { path: '/api/admin/events' })

    expect(res.status).toBe(200)
    const body = res.json as ApiListResponse<AdminEventListItemDto>
    expect(body.meta).toEqual({ total: 3 })
    expect(body.data.map((event) => [event.id, event.votesCount])).toEqual([
      ['evt_1', 0],
      ['evt_2', 4],
      ['evt_3', 0],
    ])
  })
})
