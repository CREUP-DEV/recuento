import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { auditLog, events, votes } from '~~/server/db/schema'
import { deleteBannerFileIfUnused } from '~~/server/utils/bannerCleanup'
import { deleteEvent, updateEvent } from '~~/server/utils/eventMutations'
import { OPEN_VOTE_LOCK_KEY } from '~~/server/utils/voteLifecycle'
import { emitContentChanged, emitVoteStatusChange } from '~~/server/utils/sseManager'
import { argOf, fakeDbState, renderSql, resetFakeDb, type RecordedQuery } from '../helpers/fakeDb'

vi.mock('~~/server/db', async () => (await import('../helpers/fakeDb')).fakeDbModule)
vi.mock('~~/server/utils/sseManager', () => ({
  emitContentChanged: vi.fn(),
  emitVoteStatusChange: vi.fn(),
}))
vi.mock('~~/server/utils/bannerCleanup', () => ({ deleteBannerFileIfUnused: vi.fn() }))

const adminEvent = {
  context: { adminSession: { user: { email: 'admin@example.org' } } },
} as unknown as H3Event

const EVENT_ROW = {
  id: 'evt_1',
  name: 'Asamblea',
  slug: 'asamblea',
  banner: null,
  startDate: '2026-03-01 00:00:00+01',
  endDate: '2026-03-02 00:00:00+01',
  visible: true,
  order: 0,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  deletedAt: null,
} satisfies typeof events.$inferSelect

const STARTED = new Date('2026-03-01T10:00:00Z')

function auditActions() {
  return fakeDbState.queries
    .filter((q) => q.root === 'insert' && q.table === auditLog)
    .map((q) => (argOf(q, 'values') as { action: string }).action)
}

function isSelectOf(query: RecordedQuery, table: unknown) {
  return query.root === 'select' && query.table === table
}

beforeEach(() => {
  resetFakeDb()
  vi.mocked(emitContentChanged).mockClear()
  vi.mocked(emitVoteStatusChange).mockClear()
  vi.mocked(deleteBannerFileIfUnused).mockClear()
})

describe('updateEvent', () => {
  it('refuses to hide an event with an open vote and writes nothing', async () => {
    fakeDbState.respond = (query) => (isSelectOf(query, votes) ? [{ id: 'vote_1' }] : [])

    await expect(updateEvent(adminEvent, EVENT_ROW, { visible: false })).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'eventHasOpenVote' },
    })
    expect(fakeDbState.queries.filter((q) => q.root !== 'select')).toEqual([])
    expect(emitContentChanged).not.toHaveBeenCalled()
  })

  it('rolls the hide back when a vote was opened since the check', async () => {
    fakeDbState.respond = (query) => {
      if (query.root === 'update') return [{ ...EVENT_ROW, visible: false }]
      return isSelectOf(query, votes) && query.transaction > 0 ? [{ id: 'vote_1' }] : []
    }

    await expect(updateEvent(adminEvent, EVENT_ROW, { visible: false })).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'eventHasOpenVote' },
    })
    expect(fakeDbState.committed).toEqual([])
    expect(emitContentChanged).not.toHaveBeenCalled()
  })

  it('checks a single new date against the stored other end', async () => {
    await expect(
      updateEvent(adminEvent, EVENT_ROW, { endDate: '2026-02-01T00:00:00+01:00' })
    ).rejects.toMatchObject({ statusCode: 400, data: { messageKey: 'invalidDateRange' } })
    expect(fakeDbState.queries).toEqual([])
  })

  it('answers 404 when the event was deleted since the lookup, and broadcasts nothing', async () => {
    // The update matches no row: deleted_at is no longer null.
    await expect(updateEvent(adminEvent, EVENT_ROW, { visible: true })).rejects.toMatchObject({
      statusCode: 404,
      data: { messageKey: 'eventNotFound' },
    })

    const update = fakeDbState.queries.find((q) => q.root === 'update' && q.table === events)
    expect(renderSql(argOf(update, 'where')).sql).toContain('"deleted_at" is null')
    expect(fakeDbState.committed).toEqual([])
    expect(emitVoteStatusChange).not.toHaveBeenCalled()
    expect(emitContentChanged).not.toHaveBeenCalled()
    expect(auditActions()).toEqual([])
  })

  it('answers 400 when nothing would change', async () => {
    await expect(updateEvent(adminEvent, EVENT_ROW, {})).rejects.toMatchObject({
      statusCode: 400,
      data: { messageKey: 'missingUpdateFields' },
    })
  })

  it('broadcasts every vote with its visibility under the event', async () => {
    fakeDbState.respond = (query) => {
      if (query.root === 'update') return [{ ...EVENT_ROW, visible: true }]
      if (isSelectOf(query, votes)) {
        return [
          { id: 'vote_1', open: false, visible: true, startedAt: STARTED, endedAt: STARTED },
          { id: 'vote_2', open: false, visible: false, startedAt: null, endedAt: null },
        ]
      }
      return []
    }

    const updated = await updateEvent(
      adminEvent,
      { ...EVENT_ROW, visible: false },
      { visible: true }
    )

    expect(updated).toMatchObject({ id: 'evt_1', visible: true })
    expect(vi.mocked(emitVoteStatusChange).mock.calls.map(([payload]) => payload)).toEqual([
      {
        type: 'vote-status-change',
        voteId: 'vote_1',
        eventId: 'evt_1',
        open: false,
        visible: true,
        startedAt: STARTED.toISOString(),
        endedAt: STARTED.toISOString(),
      },
      {
        type: 'vote-status-change',
        voteId: 'vote_2',
        eventId: 'evt_1',
        open: false,
        visible: false,
        startedAt: null,
        endedAt: null,
      },
    ])
    expect(emitContentChanged).toHaveBeenCalledExactlyOnceWith({
      type: 'content-changed',
      scope: 'event',
      eventId: 'evt_1',
    })
    expect(auditActions()).toEqual(['event.update'])
  })

  it('emits no vote status for a change that leaves visibility alone', async () => {
    fakeDbState.respond = (query) =>
      query.root === 'update' ? [{ ...EVENT_ROW, slug: 'pleno' }] : []

    await updateEvent(adminEvent, EVENT_ROW, { slug: 'pleno' })

    expect(emitVoteStatusChange).not.toHaveBeenCalled()
    expect(deleteBannerFileIfUnused).not.toHaveBeenCalled()
  })
})

describe('deleteEvent', () => {
  it('closes the open vote on screen and soft-deletes the event and its votes', async () => {
    fakeDbState.respond = (query) => {
      if (isSelectOf(query, votes)) return [{ id: 'vote_1', eventId: 'evt_1', startedAt: STARTED }]
      if (query.root === 'update' && query.table === events) return [EVENT_ROW]
      return []
    }

    await deleteEvent(adminEvent, 'evt_1')

    const voteUpdate = fakeDbState.queries.find((q) => q.root === 'update' && q.table === votes)
    expect(argOf(voteUpdate, 'set')).toMatchObject({
      visible: false,
      open: false,
      deletedAt: expect.any(Date),
    })
    expect(emitVoteStatusChange).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        voteId: 'vote_1',
        eventId: 'evt_1',
        open: false,
        visible: false,
        startedAt: STARTED.toISOString(),
      })
    )
    expect(emitContentChanged).toHaveBeenCalledExactlyOnceWith({
      type: 'content-changed',
      scope: 'events',
      eventId: 'evt_1',
    })
    expect(auditActions()).toEqual(['event.delete'])
  })

  // createVote holds the event row FOR SHARE: updating it first, in the same
  // transaction as the votes, leaves no window for a vote under a deleted event.
  // The open-vote lock then orders the delete against openVote.
  it('soft-deletes the event, takes the open-vote lock, then its votes, in one transaction', async () => {
    fakeDbState.respond = (query) =>
      query.root === 'update' && query.table === events ? [EVENT_ROW] : []

    await deleteEvent(adminEvent, 'evt_1')

    const writes = fakeDbState.queries.filter((q) => q.root !== 'insert')
    const label = (q: RecordedQuery) =>
      q.root === 'execute' ? 'lock' : q.table === events ? 'events' : 'votes'
    expect(writes.map((q) => [q.root, label(q)])).toEqual([
      ['update', 'events'],
      ['execute', 'lock'],
      ['select', 'votes'],
      ['update', 'votes'],
    ])
    expect(renderSql(writes[1]!.table).sql).toBe(
      `SELECT pg_advisory_xact_lock(${OPEN_VOTE_LOCK_KEY})`
    )
    const tx = writes[0]!.transaction
    expect(tx).not.toBe(0)
    expect(writes.every((q) => q.transaction === tx)).toBe(true)
    expect(fakeDbState.committed).toEqual([tx])
  })

  it('answers 404 for an unknown or deleted event and touches no vote', async () => {
    await expect(deleteEvent(adminEvent, 'evt_1')).rejects.toMatchObject({
      statusCode: 404,
      data: { messageKey: 'eventNotFound' },
    })
    expect(fakeDbState.queries.some((q) => q.root === 'update' && q.table === votes)).toBe(false)
    expect(emitContentChanged).not.toHaveBeenCalled()
    expect(auditActions()).toEqual([])
  })
})
