import { defineEventHandler } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { requireOptionInAdminScope, requireVoteInAdminScope } from '~~/server/utils/adminVoteScope'
import { getAdminAccessForUpdate } from '~~/server/utils/adminAccess'
import deleteVote from '~~/server/api/admin/events/[id]/votes/[voteId].delete'
import deleteOption from '~~/server/api/admin/events/[id]/votes/[voteId]/options/[optionId].delete'
import deleteAccess from '~~/server/api/admin/access/[id].delete'
import { argOf, fakeDbState, resetFakeDb } from '../helpers/fakeDb'
import { runWithMiddleware } from '../helpers/h3'

vi.mock('~~/server/db', async () => (await import('../helpers/fakeDb')).fakeDbModule)
vi.mock('~~/server/utils/adminVoteScope', () => ({
  requireOptionInAdminScope: vi.fn(),
  requireVoteInAdminScope: vi.fn(),
}))
vi.mock('~~/server/utils/adminAccess', () => ({
  assertAdminAccessCanBeRevoked: vi.fn(),
  getAdminAccessForUpdate: vi.fn(),
}))
vi.mock('~~/server/utils/sseManager', () => ({
  emitContentChanged: vi.fn(),
  emitVoteStatusChange: vi.fn(),
}))

// Mounted without a route in front of the router, so the request reaches it.
const passThrough = defineEventHandler(() => undefined)

const routes = {
  '/events/:id/votes/:voteId/options/:optionId': deleteOption,
  '/events/:id/votes/:voteId': deleteVote,
  '/access/:id': deleteAccess,
}

beforeEach(() => {
  resetFakeDb()
  vi.mocked(requireVoteInAdminScope).mockResolvedValue({ id: 'vote1', open: false } as never)
  vi.mocked(requireOptionInAdminScope).mockResolvedValue({ id: 'opt1' } as never)
  vi.mocked(getAdminAccessForUpdate).mockResolvedValue({ id: 'acc1' } as never)
  // Every UPDATE ... RETURNING / SELECT finds its row, but no option holds votes.
  fakeDbState.respond = (query) => {
    const columns = query.root === 'select' ? argOf(query, 'select') : undefined
    const asksForVotes =
      typeof columns === 'object' && columns !== null && 'countedOptionId' in columns
    return query.root === 'insert' || asksForVotes ? [] : [{ id: 'row1', eventId: 'event1' }]
  }
})

describe('admin deletes', () => {
  it.each([
    ['a vote', '/events/event1/votes/vote1'],
    ['an option', '/events/event1/votes/vote1/options/opt1'],
    ['an admin access entry', '/access/acc1'],
  ])('deleting %s answers 204 with no body', async (_label, path) => {
    const response = await runWithMiddleware(passThrough, routes, { method: 'DELETE', path })

    expect(response.status).toBe(204)
    expect(response.text).toBe('')
  })
})
