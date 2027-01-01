import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { auditLog, voteOptions, votes } from '~~/server/db/schema'
import { requireOptionInAdminScope, requireVoteInAdminScope } from '~~/server/utils/adminVoteScope'
import { emitVoteCountUpdate } from '~~/server/utils/voteCountEmitter'
import {
  createVoteOption,
  deleteVoteOption,
  reorderVoteOptions,
  updateVoteOption,
} from '~~/server/utils/voteOptionMutations'
import { argOf, fakeDbState, renderSql, resetFakeDb, type RecordedQuery } from '../helpers/fakeDb'

vi.mock('~~/server/db', async () => (await import('../helpers/fakeDb')).fakeDbModule)
vi.mock('~~/server/utils/adminVoteScope', () => ({
  requireOptionInAdminScope: vi.fn(),
  requireVoteInAdminScope: vi.fn(),
}))
vi.mock('~~/server/utils/sseManager', () => ({ emitContentChanged: vi.fn() }))
vi.mock('~~/server/utils/voteCountEmitter', () => ({ emitVoteCountUpdate: vi.fn() }))

const adminEvent = {
  context: { adminSession: { user: { email: 'admin@example.org' } } },
} as unknown as H3Event

const optionRef = { eventId: 'event1', voteId: 'vote1', optionId: 'opt1' }

/** What drizzle rejects with on a unique violation: the pg error is the cause. */
function uniqueViolation(constraint: string) {
  return Object.assign(new Error('Failed query'), {
    cause: Object.assign(new Error('duplicate key value'), { code: '23505', constraint }),
  })
}

function optionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'opt1',
    voteId: 'vote1',
    label: 'Sí',
    color: '#112233',
    shortcut: '1',
    order: 0,
    ...overrides,
  }
}

function auditValues() {
  return fakeDbState.queries
    .filter((q) => q.root === 'insert' && q.table === auditLog)
    .map((q) => argOf(q, 'values'))
}

/** The vote row each transaction locks FOR SHARE; null when it is gone. */
let lockedVote: { open: boolean } | null

function isVoteLock(query: RecordedQuery) {
  return query.root === 'select' && query.table === votes
}

/** Whether the closed vote holds votes (hasRecordedVotes). */
let recordedVotes: boolean

function isRecordedVotesCheck(query: RecordedQuery) {
  const columns = query.root === 'select' ? argOf(query, 'select') : undefined
  return typeof columns === 'object' && columns !== null && 'countedOptionId' in columns
}

beforeEach(() => {
  resetFakeDb()
  vi.mocked(requireVoteInAdminScope).mockResolvedValue({ id: 'vote1', open: false } as never)
  vi.mocked(requireOptionInAdminScope).mockResolvedValue(optionRow() as never)

  // Every test sets `respond` for the option queries; the vote lock taken at
  // the start of each transaction answers `lockedVote` whatever it sets.
  lockedVote = { open: false }
  recordedVotes = false
  let respond = fakeDbState.respond
  Object.defineProperty(fakeDbState, 'respond', {
    configurable: true,
    get: () => (query: RecordedQuery) => {
      if (isVoteLock(query)) return lockedVote ? [lockedVote] : []
      if (isRecordedVotesCheck(query)) return recordedVotes ? [{ countedOptionId: 'opt1' }] : []
      return respond(query)
    },
    set: (next: typeof respond) => {
      respond = next
    },
  })
})

describe('option changes lock the vote inside their transaction', () => {
  const cases = [
    ['create', () => createVoteOption(adminEvent, optionRef, { label: 'Otra', canWin: true })],
    ['update', () => updateVoteOption(adminEvent, optionRef, { label: 'Otra' })],
    ['reorder', () => reorderVoteOptions(adminEvent, optionRef, { orderedIds: ['opt1'] })],
    ['delete', () => deleteVoteOption(adminEvent, optionRef)],
  ] as const

  // Deleted with its event (or alone) after the lookup outside the transaction.
  it.each(cases)('%s answers 404 when the vote is gone and writes nothing', async (_name, run) => {
    lockedVote = null
    await expect(run()).rejects.toMatchObject({
      statusCode: 404,
      data: { messageKey: 'voteNotFound' },
    })
    const lock = fakeDbState.queries.find(isVoteLock)
    // Structural changes serialize on the vote; so a soft-deleted vote, whose
    // row is still there, must be excluded by the filter itself.
    expect(argOf(lock, 'for')).toBe('no key update')
    const where = renderSql(argOf(lock, 'where'))
    expect(where.sql).toContain('"deleted_at" is null')
    expect(where.sql).toContain('"event_id" = $')
    expect(where.params).toEqual(expect.arrayContaining(['vote1', 'event1']))
    expect(lock?.transaction).not.toBe(0)
    expect(fakeDbState.queries.some((q) => q.root === 'update' || q.root === 'insert')).toBe(false)
    expect(fakeDbState.committed).toEqual([])
  })

  // Opened after the lookup: structural changes are refused under the lock.
  it.each(cases)('%s answers 409 when the vote opened meanwhile', async (_name, run) => {
    lockedVote = { open: true }
    await expect(run()).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'optionChangeWhileOpen' },
    })
    expect(fakeDbState.queries.some((q) => q.root === 'update' || q.root === 'insert')).toBe(false)
  })
})

describe('a closed vote that holds votes', () => {
  beforeEach(() => {
    recordedVotes = true
  })

  it.each([
    ['adding an option', () => createVoteOption(adminEvent, optionRef, { label: 'Otra' })],
    ['renaming one', () => updateVoteOption(adminEvent, optionRef, { label: 'Otra' })],
    ['recolouring one', () => updateVoteOption(adminEvent, optionRef, { color: '#abcdef' })],
    ['changing a shortcut', () => updateVoteOption(adminEvent, optionRef, { shortcut: '2' })],
    [
      'a correction that also renames',
      () => updateVoteOption(adminEvent, optionRef, { canWin: false, label: 'Otra' }),
    ],
    ['reordering', () => reorderVoteOptions(adminEvent, optionRef, { orderedIds: ['opt1'] })],
    ['deleting one', () => deleteVoteOption(adminEvent, optionRef)],
  ])('refuses %s and writes nothing', async (_name, run) => {
    await expect(run()).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'voteResultRecorded' },
    })
    const lock = fakeDbState.queries.findIndex(isVoteLock)
    const check = fakeDbState.queries.findIndex(isRecordedVotesCheck)
    expect(check).toBeGreaterThan(lock)
    expect(fakeDbState.queries[check]?.transaction).toBe(fakeDbState.queries[lock]?.transaction)
    expect(fakeDbState.queries.some((q) => ['update', 'insert', 'execute'].includes(q.root))).toBe(
      false
    )
  })

  it('still corrects whether an option counts, audited and sent to the public pages', async () => {
    const updated = optionRow({ canWin: false })
    fakeDbState.respond = (query) => (query.root === 'update' ? [updated] : [])
    vi.mocked(emitVoteCountUpdate).mockClear()

    await expect(updateVoteOption(adminEvent, optionRef, { canWin: false })).resolves.toEqual(
      updated
    )
    expect(auditValues()).toEqual([
      expect.objectContaining({ action: 'option.update', after: updated }),
    ])
    expect(emitVoteCountUpdate).toHaveBeenCalledExactlyOnceWith('vote1')
  })
})

describe('updateVoteOption', () => {
  it('answers 409 when a concurrent update took the shortcut first', async () => {
    // The pre-check finds no clash; the unique index rejects the UPDATE.
    fakeDbState.respond = (query) => {
      if (query.root === 'update') throw uniqueViolation('idx_vote_options_shortcut_unique')
      return []
    }

    await expect(updateVoteOption(adminEvent, optionRef, { shortcut: '2' })).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'duplicateAccessShortcut' },
    })
    expect(auditValues()).toHaveLength(0)
  })

  it('lets any other database error through unchanged', async () => {
    const other = uniqueViolation('idx_vote_options_vote_order_unique')
    fakeDbState.respond = (query) => {
      if (query.root === 'update') throw other
      return []
    }

    await expect(updateVoteOption(adminEvent, optionRef, { label: 'No' })).rejects.toBe(other)
  })

  it('answers 409 when the pre-check finds the shortcut taken', async () => {
    fakeDbState.respond = (query) => (query.root === 'select' ? [{ id: 'opt2' }] : [])

    await expect(updateVoteOption(adminEvent, optionRef, { shortcut: '2' })).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'duplicateAccessShortcut' },
    })
    expect(fakeDbState.queries.some((q) => q.root === 'update')).toBe(false)
  })

  it('audits the row before and after the change', async () => {
    const updated = optionRow({ label: 'No' })
    fakeDbState.respond = (query) => (query.root === 'update' ? [updated] : [])

    await expect(updateVoteOption(adminEvent, optionRef, { label: 'No' })).resolves.toEqual(updated)

    expect(auditValues()).toEqual([
      {
        actorEmail: 'admin@example.org',
        action: 'option.update',
        targetType: 'option',
        targetId: 'opt1',
        before: optionRow(),
        after: updated,
      },
    ])
    expect(emitVoteCountUpdate).toHaveBeenCalledExactlyOnceWith('vote1')
  })
})

describe('createVoteOption', () => {
  it('audits the created option', async () => {
    const created = optionRow({ id: 'opt3', order: 2, shortcut: '3' })
    fakeDbState.respond = (query) => {
      if (query.root === 'select')
        return [optionRow(), optionRow({ id: 'opt2', order: 1, shortcut: '2' })]
      if (query.root === 'insert' && query.table === voteOptions) return [created]
      return []
    }

    await expect(
      createVoteOption(adminEvent, optionRef, { label: 'Abstención', canWin: true })
    ).resolves.toEqual(created)

    const insert = fakeDbState.queries.find((q) => q.root === 'insert' && q.table === voteOptions)
    expect(argOf(insert, 'values')).toMatchObject({ order: 2, shortcut: '3' })
    expect(auditValues()).toEqual([
      {
        actorEmail: 'admin@example.org',
        action: 'option.create',
        targetType: 'option',
        targetId: 'opt3',
        before: null,
        after: created,
      },
    ])
  })

  it.each([
    ['Sí', undefined, true],
    ['En blanco', undefined, false],
    ['Abstention', undefined, false],
    ['En blanco', true, true],
    ['Sí', false, false],
  ])('stores "%s" with canWin %s as %s', async (label, canWin, stored) => {
    fakeDbState.respond = (query) =>
      query.root === 'insert' && query.table === voteOptions ? [optionRow()] : []

    await createVoteOption(adminEvent, optionRef, { label, canWin })

    const insert = fakeDbState.queries.find((q) => q.root === 'insert' && q.table === voteOptions)
    expect(argOf(insert, 'values')).toMatchObject({ canWin: stored })
  })

  it('answers 409 when a concurrent create took the shortcut first', async () => {
    fakeDbState.respond = (query) => {
      if (query.root === 'insert') throw uniqueViolation('idx_vote_options_shortcut_unique')
      return []
    }

    await expect(
      createVoteOption(adminEvent, optionRef, { label: 'Sí', shortcut: '1', canWin: true })
    ).rejects.toMatchObject({ statusCode: 409, data: { messageKey: 'duplicateAccessShortcut' } })
  })
})

describe('reorderVoteOptions', () => {
  it('audits the order and colors before and after', async () => {
    const before = [
      { id: 'a', order: 0, color: '#111111' },
      { id: 'b', order: 1, color: '#222222' },
    ]
    const after = [
      optionRow({ id: 'b', order: 0, color: '#abcdef' }),
      optionRow({ id: 'a', order: 1, color: '#111111' }),
    ]
    let selects = 0
    fakeDbState.respond = (query) => {
      if (query.root !== 'select') return []
      selects += 1
      return selects === 1 ? before : after
    }

    await expect(
      reorderVoteOptions(adminEvent, optionRef, {
        orderedIds: ['b', 'a'],
        colorOverrides: { b: '#abcdef' },
      })
    ).resolves.toEqual(after)

    expect(fakeDbState.queries.filter((q) => q.root === 'execute')).toHaveLength(3)
    expect(auditValues()).toEqual([
      {
        actorEmail: 'admin@example.org',
        action: 'option.reorder',
        targetType: 'vote',
        targetId: 'vote1',
        before,
        after: [
          { id: 'b', order: 0, color: '#abcdef' },
          { id: 'a', order: 1, color: '#111111' },
        ],
      },
    ])
  })

  it('refuses an order that is not exactly the current options', async () => {
    fakeDbState.respond = (query) => (query.root === 'select' ? [{ id: 'a' }, { id: 'b' }] : [])

    await expect(
      reorderVoteOptions(adminEvent, optionRef, { orderedIds: ['a', 'a'] })
    ).rejects.toMatchObject({ statusCode: 400, data: { messageKey: 'invalidOptionSet' } })
    expect(fakeDbState.queries.some((q) => q.root === 'execute')).toBe(false)
    expect(auditValues()).toHaveLength(0)
  })
})

describe('deleteVoteOption', () => {
  it('soft-deletes the option and renumbers the rest from 0 with their shortcuts', async () => {
    fakeDbState.respond = (query) => {
      // The soft delete returns its row; the renumbering UPDATEs return nothing.
      if (query.root === 'update') {
        return query.calls.some((call) => call.method === 'returning') ? [optionRow()] : []
      }
      if (query.root === 'select') return [{ id: 'opt2' }, { id: 'opt3' }]
      return []
    }

    await deleteVoteOption(adminEvent, optionRef)

    const updates = fakeDbState.queries.filter(
      (q) => q.root === 'update' && q.table === voteOptions
    )
    expect(argOf(updates[0], 'set')).toMatchObject({ shortcut: null, deletedAt: expect.any(Date) })
    expect(updates.slice(1).map((q) => argOf(q, 'set'))).toEqual([
      { order: 0, shortcut: '1' },
      { order: 1, shortcut: '2' },
    ])
    expect(new Set(updates.map((q) => q.transaction)).size).toBe(1)
    expect(auditValues()).toEqual([
      expect.objectContaining({ action: 'option.delete', targetId: 'opt1' }),
    ])
  })

  it('refuses while the vote is open and writes nothing', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValueOnce({ id: 'vote1', open: true } as never)

    await expect(deleteVoteOption(adminEvent, optionRef)).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'optionChangeWhileOpen' },
    })
    expect(fakeDbState.queries).toHaveLength(0)
  })

  it('answers 404 when the option was already gone', async () => {
    fakeDbState.respond = () => []

    await expect(deleteVoteOption(adminEvent, optionRef)).rejects.toMatchObject({
      statusCode: 404,
      data: { messageKey: 'optionNotFound' },
    })
    expect(auditValues()).toHaveLength(0)
  })

  // A second DELETE racing the first finds the row already soft-deleted: it
  // must match nothing (404, no second audit) instead of deleting it again.
  it('only soft-deletes an option that is not deleted yet', async () => {
    await deleteVoteOption(adminEvent, optionRef).catch(() => {})

    const update = fakeDbState.queries.find((q) => q.root === 'update' && q.table === voteOptions)
    expect(renderSql(argOf(update, 'where')).sql).toContain('"deleted_at" is null')
  })
})
