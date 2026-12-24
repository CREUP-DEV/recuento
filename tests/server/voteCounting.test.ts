import { defineEventHandler, type H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { auditLog, voteOptions, votes } from '~~/server/db/schema'
import { logError } from '~~/server/utils/logger'
import { emitVoteCountUpdate } from '~~/server/utils/voteCountEmitter'
import {
  changeOptionCount,
  openVoteGuard,
  setOptionCount,
  updateOptionCountIfOpen,
} from '~~/server/utils/voteCounting'
import incrementHandler from '~~/server/api/admin/events/[id]/votes/[voteId]/options/[optionId]/increment.post'
import decrementHandler from '~~/server/api/admin/events/[id]/votes/[voteId]/options/[optionId]/decrement.post'
import {
  argOf,
  fakeDb,
  fakeDbState,
  renderSql,
  resetFakeDb,
  type RecordedQuery,
} from '../helpers/fakeDb'
import { runWithMiddleware } from '../helpers/h3'

vi.mock('~~/server/db', async () => (await import('../helpers/fakeDb')).fakeDbModule)
vi.mock('~~/server/utils/voteCountEmitter', () => ({ emitVoteCountUpdate: vi.fn() }))
vi.mock('~~/server/utils/logger', () => ({ logError: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }))

const emitMock = vi.mocked(emitVoteCountUpdate)
// Mounted without a route in front of the router, so the request reaches it.
const passThrough = defineEventHandler(() => undefined)

const ref = { eventId: 'event1', voteId: 'vote1', optionId: 'opt1' }

const adminEvent = {
  context: { adminSession: { user: { email: 'admin@example.org' } } },
} as unknown as H3Event

function optionRow(overrides: Record<string, unknown> = {}) {
  return { id: 'opt1', voteId: 'vote1', label: 'Sí', count: 4, version: 9, ...overrides }
}

function queriesOn(root: RecordedQuery['root'], table: unknown) {
  return fakeDbState.queries.filter((query) => query.root === root && query.table === table)
}

beforeEach(() => {
  resetFakeDb()
})

describe('openVoteGuard', () => {
  it('requires an open, undeleted vote of the event and takes FOR SHARE OF votes', () => {
    const { sql, params } = renderSql(openVoteGuard(ref))

    expect(sql).toMatch(/^exists \(select "votes"\."id" from "votes"/)
    expect(sql).toContain('inner join "events" on "events"."id" = "votes"."event_id"')
    expect(sql).toContain('"votes"."id" = $1')
    expect(sql).toContain('"votes"."event_id" = $2')
    expect(sql).toContain('"votes"."open" = $3')
    expect(sql).toContain('"votes"."deleted_at" is null')
    expect(sql).toContain('"events"."deleted_at" is null')
    expect(sql).toMatch(/for share of "votes"\)$/)
    expect(params).toEqual(['vote1', 'event1', true])
  })
})

describe('updateOptionCountIfOpen', () => {
  it('updates only the option of that vote behind the open-vote guard and bumps the version', async () => {
    fakeDbState.respond = () => [optionRow({ count: 5, version: 10 })]

    const updated = await updateOptionCountIfOpen(fakeDb as never, ref, 7)

    expect(updated).toEqual(optionRow({ count: 5, version: 10 }))
    const [update] = queriesOn('update', voteOptions)
    const set = argOf(update, 'set') as Record<string, unknown>
    expect(set.count).toBe(7)
    expect(renderSql(set.version).sql).toBe('"vote_options"."version" + 1')

    const where = renderSql(argOf(update, 'where'))
    expect(where.sql).toMatch(
      /^\("vote_options"\."id" = \$1 and "vote_options"\."vote_id" = \$2 and "vote_options"\."deleted_at" is null and exists \(/
    )
    expect(where.sql).toContain('for share of "votes"')
    expect(where.params).toEqual(['opt1', 'vote1', 'vote1', 'event1', true])
    expect(update!.calls.map((call) => call.method)).toContain('returning')
  })

  it('returns null when the guard matches no row', async () => {
    fakeDbState.respond = () => []
    await expect(updateOptionCountIfOpen(fakeDb as never, ref, 1)).resolves.toBeNull()
  })
})

describe('changeOptionCount', () => {
  it.each([
    ['increment', '"vote_options"."count" + 1'],
    ['decrement', 'GREATEST("vote_options"."count" - 1, 0)'],
  ] as const)('%s writes %s and announces the new counts', async (change, expression) => {
    fakeDbState.respond = () => [optionRow()]

    await expect(changeOptionCount(ref, change)).resolves.toEqual(optionRow())

    const [update] = queriesOn('update', voteOptions)
    const set = argOf(update, 'set') as Record<string, unknown>
    expect(renderSql(set.count).sql).toBe(expression)
    expect(emitMock).toHaveBeenCalledExactlyOnceWith('vote1')
    // +1/-1 are never audited.
    expect(queriesOn('insert', auditLog)).toHaveLength(0)
  })

  it('answers 409 and announces nothing when the vote is not open', async () => {
    fakeDbState.respond = () => []

    await expect(changeOptionCount(ref, 'increment')).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'voteNotOpenOrOptionMissing' },
    })
    expect(emitMock).not.toHaveBeenCalled()
  })
})

describe('increment and decrement handlers', () => {
  const routes = {
    '/events/:id/votes/:voteId/options/:optionId/increment': incrementHandler,
    '/events/:id/votes/:voteId/options/:optionId/decrement': decrementHandler,
  }

  it.each(['increment', 'decrement'])(
    '%s counts every request, whatever x-request-id it carries',
    async (change) => {
      fakeDbState.respond = (query) => (query.root === 'update' ? [optionRow()] : [])
      const request = {
        method: 'POST',
        path: `/events/event1/votes/vote1/options/opt1/${change}`,
        headers: { 'x-request-id': 'same-id-every-time' },
      }

      const first = await runWithMiddleware(passThrough, routes, request)
      const second = await runWithMiddleware(passThrough, routes, request)

      for (const response of [first, second]) {
        expect(response.status).toBe(200)
        expect(response.json).toEqual({ data: optionRow() })
      }
      expect(queriesOn('update', voteOptions)).toHaveLength(2)
      // No deduplication bookkeeping: nothing but the count update runs.
      expect(fakeDbState.queries.every((query) => query.root === 'update')).toBe(true)
      expect(emitMock).toHaveBeenCalledTimes(2)
    }
  )
})

describe('setOptionCount', () => {
  it('locks the vote, then the option, and audits the count it replaced', async () => {
    fakeDbState.respond = (query) => {
      if (query.root === 'select' && query.table === voteOptions) return [optionRow({ count: 3 })]
      if (query.root === 'select' && query.table === votes) return [{ open: true }]
      if (query.root === 'update') return [optionRow({ count: 12, version: 10 })]
      return []
    }

    await expect(setOptionCount(adminEvent, ref, 12, 9)).resolves.toEqual(
      optionRow({ count: 12, version: 10 })
    )

    const [lockVote, lockOption, update, audit] = fakeDbState.queries
    expect(lockVote).toMatchObject({
      root: 'select',
      table: votes,
      transaction: expect.any(Number),
    })
    expect(argOf(lockVote, 'for')).toBe('share')
    expect(lockOption).toMatchObject({ root: 'select', table: voteOptions })
    expect(argOf(lockOption, 'for')).toBe('update')
    expect(update).toMatchObject({ root: 'update', table: voteOptions })
    expect(update!.transaction).toBe(lockVote!.transaction)
    expect((argOf(update, 'set') as Record<string, unknown>).count).toBe(12)

    expect(audit).toMatchObject({ root: 'insert', table: auditLog, transaction: 0 })
    expect(argOf(audit, 'values')).toEqual({
      actorEmail: 'admin@example.org',
      action: 'option.set_count',
      targetType: 'option',
      targetId: 'opt1',
      before: { count: 3 },
      after: { count: 12, version: 10 },
    })
    expect(emitMock).toHaveBeenCalledExactlyOnceWith('vote1')
  })

  it('still returns the stored count when the audit insert fails', async () => {
    fakeDbState.respond = (query) => {
      if (query.root === 'insert' && query.table === auditLog) throw new Error('pool timeout')
      if (query.root === 'select' && query.table === voteOptions) return [optionRow({ count: 3 })]
      if (query.root === 'select' && query.table === votes) return [{ open: true }]
      if (query.root === 'update') return [optionRow({ count: 12, version: 10 })]
      return []
    }

    await expect(setOptionCount(adminEvent, ref, 12, 9)).resolves.toEqual(
      optionRow({ count: 12, version: 10 })
    )

    expect(emitMock).toHaveBeenCalledExactlyOnceWith('vote1')
    expect(queriesOn('insert', auditLog)).toHaveLength(1)
    expect(logError).toHaveBeenCalledWith(
      'audit.write',
      expect.any(Error),
      { action: 'option.set_count', targetType: 'option', targetId: 'opt1' },
      adminEvent
    )
  })

  it('answers 409 and writes no audit when the vote is not open', async () => {
    fakeDbState.respond = (query) =>
      query.root === 'select' && query.table === voteOptions ? [optionRow({ count: 3 })] : []

    await expect(setOptionCount(adminEvent, ref, 12, 9)).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'voteNotOpenOrOptionMissing' },
    })
    expect(queriesOn('insert', auditLog)).toHaveLength(0)
    expect(emitMock).not.toHaveBeenCalled()
  })

  it.each([
    ['refuses a count that changed since the operator saw it', 4, 'optionCountChanged'],
    ['accepts a repeated request that is already stored', 12, null],
  ])('%s, writing and announcing nothing', async (_label, stored, messageKey) => {
    const current = optionRow({ count: stored, version: 10 })
    fakeDbState.respond = (query) => {
      if (query.root === 'select' && query.table === voteOptions) return [current]
      if (query.root === 'select' && query.table === votes) return [{ open: true }]
      return []
    }

    const result = setOptionCount(adminEvent, ref, 12, 9)
    if (messageKey) {
      await expect(result).rejects.toMatchObject({ statusCode: 409, data: { messageKey } })
    } else {
      await expect(result).resolves.toEqual(current)
    }
    expect(fakeDbState.queries.every((query) => query.root === 'select')).toBe(true)
    expect(emitMock).not.toHaveBeenCalled()
  })
})
