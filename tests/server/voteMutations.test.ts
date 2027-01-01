import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { auditLog, events, voteOptions, votes } from '~~/server/db/schema'
import { emitContentChanged, emitVoteStatusChange } from '~~/server/utils/sseManager'
import { emitVoteCountUpdate } from '~~/server/utils/voteCountEmitter'
import { createVote, requireVoteParentEvent, updateVote } from '~~/server/utils/voteMutations'
import { argOf, fakeDbState, renderSql, resetFakeDb } from '../helpers/fakeDb'

vi.mock('~~/server/db', async () => (await import('../helpers/fakeDb')).fakeDbModule)
vi.mock('~~/server/utils/sseManager', () => ({
  emitContentChanged: vi.fn(),
  emitVoteStatusChange: vi.fn(),
}))
vi.mock('~~/server/utils/voteCountEmitter', () => ({ emitVoteCountUpdate: vi.fn() }))

const adminEvent = {
  context: { adminSession: { user: { email: 'admin@example.org' } } },
} as unknown as H3Event

const VOTE_ROW = {
  id: 'vote_1',
  eventId: 'evt_1',
  name: 'Votación',
  slug: 'votacion',
  open: false,
  visible: true,
  order: 0,
  startedAt: null,
  endedAt: null,
  minimumVotes: null,
  maxWinners: null,
  confettiEnabled: true,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  deletedAt: null,
} satisfies typeof votes.$inferSelect

function auditActions() {
  return fakeDbState.queries
    .filter((q) => q.root === 'insert' && q.table === auditLog)
    .map((q) => (argOf(q, 'values') as { action: string }).action)
}

beforeEach(() => {
  resetFakeDb()
  vi.mocked(emitContentChanged).mockClear()
  vi.mocked(emitVoteStatusChange).mockClear()
  vi.mocked(emitVoteCountUpdate).mockClear()
})

describe('requireVoteParentEvent', () => {
  it('answers 404 when the event does not exist', async () => {
    await expect(requireVoteParentEvent('evt_1')).rejects.toMatchObject({
      statusCode: 404,
      data: { messageKey: 'eventNotFound' },
    })
  })

  it('passes when it does', async () => {
    fakeDbState.respond = () => [{ id: 'evt_1' }]
    await expect(requireVoteParentEvent('evt_1')).resolves.toBeUndefined()
  })

  it('ignores a deleted event', async () => {
    await requireVoteParentEvent('evt_1').catch(() => {})
    expect(renderSql(argOf(fakeDbState.queries[0], 'where')).sql).toContain('"deleted_at" is null')
  })
})

describe('createVote', () => {
  it('appends the vote after the last one, inside one transaction', async () => {
    fakeDbState.respond = (query) => {
      if (query.root === 'select') return [{ nextOrder: 3 }]
      if (query.root === 'insert' && query.table === votes) return [{ ...VOTE_ROW, order: 3 }]
      return []
    }

    const created = await createVote(adminEvent, 'evt_1', {
      name: 'Votación',
      slug: 'votacion',
      visible: true,
    })

    const insert = fakeDbState.queries.find((q) => q.root === 'insert' && q.table === votes)
    expect(argOf(insert, 'values')).toMatchObject({
      eventId: 'evt_1',
      slug: 'votacion',
      order: 3,
      minimumVotes: null,
      maxWinners: null,
    })
    expect(insert?.transaction).not.toBe(0)
    expect(created.order).toBe(3)
    expect(emitContentChanged).toHaveBeenCalledExactlyOnceWith({
      type: 'content-changed',
      scope: 'vote',
      eventId: 'evt_1',
      voteId: 'vote_1',
    })
    expect(auditActions()).toEqual(['vote.create'])
  })

  it('locks the undeleted event before inserting, in the same transaction', async () => {
    fakeDbState.respond = (query) => {
      if (query.root === 'select') return [{ id: 'evt_1', nextOrder: 0 }]
      if (query.root === 'insert' && query.table === votes) return [VOTE_ROW]
      return []
    }

    await createVote(adminEvent, 'evt_1', { name: 'Votación', slug: 'votacion', visible: true })

    const parent = fakeDbState.queries.find((q) => q.root === 'select' && q.table === events)
    const insert = fakeDbState.queries.find((q) => q.root === 'insert' && q.table === votes)
    expect(argOf(parent, 'for')).toBe('share')
    expect(renderSql(argOf(parent, 'where')).sql).toContain('"deleted_at" is null')
    expect(parent?.transaction).not.toBe(0)
    expect(parent?.transaction).toBe(insert?.transaction)
    expect(fakeDbState.queries.indexOf(parent!)).toBeLessThan(fakeDbState.queries.indexOf(insert!))
  })

  it('answers 404 and inserts nothing when the event was deleted meanwhile', async () => {
    fakeDbState.respond = (query) => (query.root === 'select' && query.table === events ? [] : [{}])

    await expect(
      createVote(adminEvent, 'evt_1', { name: 'Votación', slug: 'votacion', visible: true })
    ).rejects.toMatchObject({ statusCode: 404, data: { messageKey: 'eventNotFound' } })
    expect(fakeDbState.queries.some((q) => q.root === 'insert')).toBe(false)
    expect(emitContentChanged).not.toHaveBeenCalled()
  })

  it.each([
    [false, false],
    [true, true],
    [undefined, true],
  ])('stores confettiEnabled %s as %s', async (given, stored) => {
    fakeDbState.respond = (query) => {
      if (query.root === 'select') return [{ id: 'evt_1', nextOrder: 0 }]
      if (query.root === 'insert' && query.table === votes) return [VOTE_ROW]
      return []
    }

    await createVote(adminEvent, 'evt_1', {
      name: 'Votación',
      slug: 'votacion',
      visible: true,
      confettiEnabled: given,
    })

    const insert = fakeDbState.queries.find((q) => q.root === 'insert' && q.table === votes)
    expect(argOf(insert, 'values')).toMatchObject({ confettiEnabled: stored })
  })
})

describe('updateVote', () => {
  const openVote = { ...VOTE_ROW, open: true }

  it.each([
    ['hiding', { visible: false }, 'voteHiddenOpenBlocked'],
    ['changing the minimum', { minimumVotes: 5 }, 'voteResultSettingsLocked'],
    ['changing the winner limit', { maxWinners: null }, 'voteResultSettingsLocked'],
  ])('refuses %s an open vote and writes nothing', async (_label, data, key) => {
    await expect(updateVote(adminEvent, 'evt_1', openVote, data)).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: key },
    })
    expect(fakeDbState.queries).toEqual([])
  })

  it('refuses to hide a vote that was opened since the lookup', async () => {
    fakeDbState.respond = (query) => (query.root === 'select' ? [{ id: 'vote_1' }] : [])

    await expect(
      updateVote(adminEvent, 'evt_1', VOTE_ROW, { visible: false })
    ).rejects.toMatchObject({ statusCode: 409, data: { messageKey: 'voteHiddenOpenBlocked' } })

    const update = fakeDbState.queries.find((q) => q.root === 'update')
    expect(renderSql(argOf(update, 'where')).sql).toContain('"open" = $')
    expect(emitVoteStatusChange).not.toHaveBeenCalled()
  })

  it('answers 404 when the vote went away before the update', async () => {
    await expect(
      updateVote(adminEvent, 'evt_1', VOTE_ROW, { name: 'Otra', slug: 'otra' })
    ).rejects.toMatchObject({ statusCode: 404, data: { messageKey: 'voteNotFound' } })
    expect(auditActions()).toEqual([])
  })

  // Soft-deleted (alone or with its event) since the lookup: the row is still
  // there, so only the filter keeps the update and its broadcasts out.
  it('updates only a vote of this event that is not deleted', async () => {
    await updateVote(adminEvent, 'evt_1', VOTE_ROW, { visible: false }).catch(() => {})

    const update = fakeDbState.queries.find((q) => q.root === 'update' && q.table === votes)
    const where = renderSql(argOf(update, 'where'))
    expect(where.sql).toContain('"deleted_at" is null')
    expect(where.sql).toContain('"event_id" = $')
    expect(where.params).toContain('evt_1')
    expect(emitVoteStatusChange).not.toHaveBeenCalled()
  })

  it('re-sends the counts of a closed vote when its result settings change', async () => {
    fakeDbState.respond = (query) =>
      query.root === 'update' ? [{ ...VOTE_ROW, minimumVotes: 5 }] : []

    await updateVote(adminEvent, 'evt_1', VOTE_ROW, { minimumVotes: 5 })

    expect(emitVoteCountUpdate).toHaveBeenCalledExactlyOnceWith('vote_1')
    expect(emitVoteStatusChange).not.toHaveBeenCalled()
    expect(auditActions()).toEqual(['vote.update'])
  })

  it.each([
    ['the minimum', { minimumVotes: 5 }],
    ['the winner limit', { maxWinners: 2 }],
  ])('refuses to change %s of a closed vote that holds votes', async (_label, data) => {
    fakeDbState.respond = (query) => {
      if (query.root === 'update') return [{ ...VOTE_ROW, ...data }]
      if (query.root === 'select' && query.table === voteOptions) return [{ countedOptionId: 'a' }]
      return []
    }

    await expect(updateVote(adminEvent, 'evt_1', VOTE_ROW, data)).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'voteResultRecorded' },
    })

    // Asked under the row lock of the update, which the throw rolls back.
    const [update, check] = fakeDbState.queries
    expect(update?.root).toBe('update')
    expect(check?.transaction).toBe(update?.transaction)
    expect(renderSql(argOf(check, 'where')).sql).toContain('"count" > $')
    expect(fakeDbState.committed).toEqual([])
    expect(emitVoteCountUpdate).not.toHaveBeenCalled()
    expect(auditActions()).toEqual([])
  })

  it('still renames or hides a closed vote that holds votes', async () => {
    fakeDbState.respond = (query) => {
      if (query.root === 'update') return [{ ...VOTE_ROW, name: 'Otra', slug: 'otra' }]
      if (query.root === 'select' && query.table === voteOptions) return [{ countedOptionId: 'a' }]
      return []
    }

    await expect(
      updateVote(adminEvent, 'evt_1', VOTE_ROW, { name: 'Otra', slug: 'otra', visible: false })
    ).resolves.toMatchObject({ name: 'Otra' })
  })

  it('broadcasts a visibility change without re-sending counts', async () => {
    fakeDbState.respond = (query) =>
      query.root === 'update' ? [{ ...VOTE_ROW, visible: false }] : []

    await updateVote(adminEvent, 'evt_1', VOTE_ROW, { visible: false })

    expect(emitVoteStatusChange).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ voteId: 'vote_1', eventId: 'evt_1', open: false, visible: false })
    )
    expect(emitVoteCountUpdate).not.toHaveBeenCalled()
    expect(emitContentChanged).toHaveBeenCalledExactlyOnceWith({
      type: 'content-changed',
      scope: 'vote',
      eventId: 'evt_1',
      voteId: 'vote_1',
    })
  })
})
