import type { H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { auditLog, voteOptions } from '~~/server/db/schema'
import { requireOptionInAdminScope, requireVoteInAdminScope } from '~~/server/utils/adminVoteScope'
import { emitVoteCountUpdate } from '~~/server/utils/voteCountEmitter'
import {
  createVoteOption,
  reorderVoteOptions,
  updateVoteOption,
} from '~~/server/utils/voteOptionMutations'
import { argOf, fakeDbState, resetFakeDb } from '../helpers/fakeDb'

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

beforeEach(() => {
  resetFakeDb()
  vi.mocked(requireVoteInAdminScope).mockResolvedValue({ id: 'vote1', open: false } as never)
  vi.mocked(requireOptionInAdminScope).mockResolvedValue(optionRow() as never)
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
