import type { H3Event } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { auditLog, events, voteOptions, votes } from '~~/server/db/schema'
import { requireEventInAdminScope, requireVoteInAdminScope } from '~~/server/utils/adminVoteScope'
import { logError } from '~~/server/utils/logger'
import { emitVoteClosed, emitVoteStatusChange, emitVoteUpdate } from '~~/server/utils/sseManager'
import { closeVote, openVote } from '~~/server/utils/voteLifecycle'
import { argOf, fakeDbState, renderSql, resetFakeDb, type RecordedQuery } from '../helpers/fakeDb'

// The real voteCountEmitter runs on top of the fake db, so the vote-count-update
// checked here is the one clients would get.
vi.mock('~~/server/db', async () => (await import('../helpers/fakeDb')).fakeDbModule)
vi.mock('~~/server/utils/adminVoteScope', () => ({
  requireEventInAdminScope: vi.fn(),
  requireVoteInAdminScope: vi.fn(),
}))
vi.mock('~~/server/utils/sseManager', () => ({
  emitVoteClosed: vi.fn(),
  emitVoteStatusChange: vi.fn(),
  emitVoteUpdate: vi.fn(),
}))
vi.mock('~~/server/utils/logger', () => ({ logError: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }))

const adminEvent = {
  context: { adminSession: { user: { email: 'admin@example.org' } } },
} as unknown as H3Event

const startedAt = new Date('2026-12-06T10:00:00Z')
const endedAt = new Date('2026-12-06T10:05:00Z')

function voteRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'vote1',
    eventId: 'event1',
    name: 'Presupuestos',
    open: false,
    visible: true,
    minimumVotes: 10,
    maxWinners: 1,
    confettiEnabled: true,
    startedAt: null as Date | null,
    endedAt: null as Date | null,
    ...overrides,
  }
}

function optionRow(id: string, count: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    voteId: 'vote1',
    label: id.toUpperCase(),
    color: '#112233',
    count,
    version: count,
    order: 0,
    canWin: true,
    ...overrides,
  }
}

/** The emitter's join of votes, events and options, as one row per option. */
function emitterRow(vote: ReturnType<typeof voteRow>, option: ReturnType<typeof optionRow>) {
  return {
    eventId: vote.eventId,
    minimumVotes: vote.minimumVotes,
    maxWinners: vote.maxWinners,
    confettiEnabled: vote.confettiEnabled,
    optionId: option.id,
    label: option.label,
    color: option.color,
    count: option.count,
    version: option.version,
    canWin: option.canWin,
  }
}

const isEmitterQuery = (query: RecordedQuery) =>
  query.root === 'select' && query.calls.some((call) => call.method === 'leftJoin')

/** openVote's check of the event, inside its transaction. */
const isEventLock = (query: RecordedQuery) => query.root === 'select' && query.table === events

function auditInserts() {
  return fakeDbState.queries.filter((q) => q.root === 'insert' && q.table === auditLog)
}

/** Wraps `respond` so the audit insert fails, as on a pool timeout. */
function failAuditInsert() {
  const respond = fakeDbState.respond
  fakeDbState.respond = (query) => {
    if (query.root === 'insert' && query.table === auditLog) throw new Error('audit insert failed')
    return respond(query)
  }
}

beforeEach(() => {
  resetFakeDb()
  vi.useFakeTimers()
  vi.mocked(requireEventInAdminScope).mockResolvedValue({ id: 'event1', visible: true } as never)
})

afterEach(async () => {
  // Let scheduled count emits finish so the emitter starts the next test idle.
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

describe('openVote', () => {
  function respondToOpen(options: Array<ReturnType<typeof optionRow>>) {
    const opened = voteRow({ open: true, startedAt })
    fakeDbState.respond = (query) => {
      if (isEmitterQuery(query)) return options.map((option) => emitterRow(opened, option))
      if (isEventLock(query)) return [{ visible: true }]
      if (query.root === 'select' && query.table === voteOptions) return options
      if (query.root === 'update' && query.table === votes) return [opened]
      return []
    }
    return opened
  }

  it('announces thresholdReached for counts kept from an earlier round', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow({ endedAt }) as never)
    respondToOpen([
      optionRow('yes', 12),
      optionRow('no', 3),
      optionRow('abst', 15, { canWin: false }),
    ])

    await openVote(adminEvent, 'event1', 'vote1')
    await vi.advanceTimersByTimeAsync(50)

    expect(emitVoteUpdate).toHaveBeenCalledTimes(1)
    const [update] = vi.mocked(emitVoteUpdate).mock.calls[0]!
    expect(update).toMatchObject({ type: 'vote-count-update', voteId: 'vote1', minimumVotes: 10 })
    expect(
      update.type === 'vote-count-update' &&
        update.options.map((o) => [o.id, o.count, o.thresholdReached])
    ).toEqual([
      ['yes', 12, true],
      ['no', 3, false],
      ['abst', 15, false],
    ])
  })

  it('opens under the advisory lock, then announces the status change and audits', async () => {
    const before = voteRow()
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(before as never)
    const opened = respondToOpen([optionRow('yes', 0)])

    await expect(openVote(adminEvent, 'event1', 'vote1')).resolves.toEqual(opened)

    const inTransaction = fakeDbState.queries.filter((q) => q.transaction > 0)
    expect(inTransaction.map((q) => q.root)).toEqual(['select', 'execute', 'select', 'update'])
    expect(inTransaction[0]!.table).toBe(events)
    expect(argOf(inTransaction[0], 'for')).toBe('share')
    expect(renderSql(inTransaction[1]!.table).sql).toBe('SELECT pg_advisory_xact_lock(1000001)')
    expect(argOf(inTransaction[3], 'set')).toMatchObject({ open: true, endedAt: null })
    expect(fakeDbState.committed).toEqual([inTransaction[0]!.transaction])

    expect(emitVoteStatusChange).toHaveBeenCalledExactlyOnceWith({
      type: 'vote-status-change',
      voteId: 'vote1',
      eventId: 'event1',
      open: true,
      visible: true,
      startedAt: startedAt.toISOString(),
      endedAt: null,
    })
    const [audit] = auditInserts()
    expect(audit!.transaction).toBe(0)
    expect(argOf(audit, 'values')).toEqual({
      actorEmail: 'admin@example.org',
      action: 'vote.open',
      targetType: 'vote',
      targetId: 'vote1',
      before,
      after: opened,
    })
  })

  it('opens only a vote that is still closed, visible and not deleted', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow() as never)
    respondToOpen([optionRow('yes', 0)])

    await openVote(adminEvent, 'event1', 'vote1')

    const update = fakeDbState.queries.find((q) => q.root === 'update' && q.table === votes)
    expect(renderSql(argOf(update, 'where'))).toMatchObject({
      sql: '("votes"."id" = $1 and "votes"."open" = $2 and "votes"."visible" = $3 and "votes"."deleted_at" is null)',
      params: ['vote1', false, true],
    })
  })

  it.each([
    ['opened by another request', [{ deletedAt: null, visible: true }], 409, 'voteAlreadyOpen'],
    ['hidden meanwhile', [{ deletedAt: null, visible: false }], 409, 'voteOpenBlockedByHiddenVote'],
    ['deleted meanwhile', [{ deletedAt: endedAt, visible: false }], 404, 'voteNotFound'],
    ['gone', [], 404, 'voteNotFound'],
  ])(
    'refuses a vote %s after the check, announcing nothing',
    async (_label, current, statusCode, messageKey) => {
      vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow() as never)
      fakeDbState.respond = (query) => {
        if (query.root === 'select' && query.table === voteOptions) return [optionRow('yes', 0)]
        if (isEventLock(query)) return [{ visible: true }]
        const columns = Object.keys((argOf(query, 'select') as object | undefined) ?? {})
        if (query.root === 'select' && columns.includes('deletedAt')) return current
        return []
      }

      await expect(openVote(adminEvent, 'event1', 'vote1')).rejects.toMatchObject({
        statusCode,
        data: { messageKey },
      })
      expect(fakeDbState.committed).toEqual([])
      expect(emitVoteStatusChange).not.toHaveBeenCalled()
      expect(auditInserts()).toHaveLength(0)
    }
  )

  it('refuses a vote whose event was hidden after the check', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow() as never)
    fakeDbState.respond = (query) => {
      if (query.root === 'select' && query.table === voteOptions) return [optionRow('yes', 0)]
      return isEventLock(query) ? [{ visible: false }] : []
    }

    await expect(openVote(adminEvent, 'event1', 'vote1')).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'voteOpenBlockedByHiddenEvent' },
    })
    expect(fakeDbState.queries.some((q) => q.root === 'update')).toBe(false)
  })

  it('answers 409 voteOpenConflict when the single-open index refuses the update', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow() as never)
    fakeDbState.respond = (query) => {
      if (query.root === 'select' && query.table === voteOptions) return [optionRow('yes', 0)]
      if (isEventLock(query)) return [{ visible: true }]
      if (query.root === 'update' && query.table === votes) {
        throw Object.assign(new Error('duplicate key value'), {
          code: '23505',
          constraint: 'idx_votes_single_open_global',
        })
      }
      return []
    }

    await expect(openVote(adminEvent, 'event1', 'vote1')).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'voteOpenConflict' },
    })
    expect(emitVoteStatusChange).not.toHaveBeenCalled()
  })

  it('still reports the open when the audit insert fails', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow() as never)
    const opened = respondToOpen([optionRow('yes', 0)])
    failAuditInsert()

    await expect(openVote(adminEvent, 'event1', 'vote1')).resolves.toEqual(opened)

    expect(emitVoteStatusChange).toHaveBeenCalledTimes(1)
    expect(auditInserts()).toHaveLength(1)
    expect(logError).toHaveBeenCalledWith(
      'audit.write',
      expect.any(Error),
      { action: 'vote.open', targetType: 'vote', targetId: 'vote1' },
      adminEvent
    )
  })

  it('reports the vote that is already open and changes nothing', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow() as never)
    fakeDbState.respond = (query) => {
      if (query.root === 'select' && query.table === voteOptions) return [optionRow('yes', 0)]
      if (isEventLock(query)) return [{ visible: true }]
      if (query.root === 'select' && query.table === votes) {
        return [{ id: 'other', eventId: 'event2', name: 'Otra votación' }]
      }
      return []
    }

    await expect(openVote(adminEvent, 'event1', 'vote1')).rejects.toMatchObject({
      statusCode: 409,
      data: {
        messageKey: 'voteOpenConflict',
        openVoteId: 'other',
        openEventId: 'event2',
        openVoteName: 'Otra votación',
      },
    })
    expect(fakeDbState.queries.some((q) => q.root === 'update')).toBe(false)
    expect(fakeDbState.committed).toEqual([])
    expect(emitVoteStatusChange).not.toHaveBeenCalled()
    expect(auditInserts()).toHaveLength(0)
  })

  it.each([
    ['an open vote', { open: true }, true, 400, 'voteAlreadyOpen'],
    ['a hidden vote', { visible: false }, true, 409, 'voteOpenBlockedByHiddenVote'],
    ['a vote of a hidden event', {}, false, 409, 'voteOpenBlockedByHiddenEvent'],
  ])('refuses %s', async (_label, vote, eventVisible, statusCode, messageKey) => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow(vote) as never)
    vi.mocked(requireEventInAdminScope).mockResolvedValue({
      id: 'event1',
      visible: eventVisible,
    } as never)

    await expect(openVote(adminEvent, 'event1', 'vote1')).rejects.toMatchObject({
      statusCode,
      data: { messageKey },
    })
    expect(fakeDbState.queries).toHaveLength(0)
  })

  it.each([
    ['no options', [], 'voteMissingOptions'],
    ['no option that can win', [{ canWin: false }], 'voteNoWinningOption'],
  ])('refuses a vote with %s', async (_label, rows, messageKey) => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow() as never)
    fakeDbState.respond = () => rows

    await expect(openVote(adminEvent, 'event1', 'vote1')).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey },
    })
    expect(fakeDbState.queries.some((q) => q.transaction > 0)).toBe(false)
  })
})

describe('closeVote', () => {
  it('closes the open vote, announces the winners and audits counts and winners', async () => {
    const before = voteRow({ open: true, startedAt })
    const closed = voteRow({ open: false, startedAt, endedAt, minimumVotes: 5 })
    const options = [
      optionRow('yes', 12),
      optionRow('no', 7),
      optionRow('abst', 20, { canWin: false }),
    ]
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(before as never)
    fakeDbState.respond = (query) => {
      if (query.root === 'update' && query.table === votes) return [closed]
      if (query.root === 'select' && query.table === voteOptions) return options
      return []
    }

    await expect(closeVote(adminEvent, 'event1', 'vote1')).resolves.toEqual({
      ...closed,
      winnerIds: ['yes'],
      tiedIds: [],
    })

    const [update] = fakeDbState.queries
    expect(update!.transaction).toBeGreaterThan(0)
    expect(renderSql(argOf(update, 'where'))).toMatchObject({
      sql: '("votes"."id" = $1 and "votes"."open" = $2)',
      params: ['vote1', true],
    })

    expect(emitVoteStatusChange).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ open: false, endedAt: endedAt.toISOString() })
    )
    expect(emitVoteClosed).toHaveBeenCalledExactlyOnceWith({
      type: 'vote-closed',
      voteId: 'vote1',
      eventId: 'event1',
      winnerIds: ['yes'],
      tiedIds: [],
      minimumVotes: 5,
      maxWinners: 1,
      confettiEnabled: true,
    })

    const [audit] = auditInserts()
    expect(argOf(audit, 'values')).toEqual({
      actorEmail: 'admin@example.org',
      action: 'vote.close',
      targetType: 'vote',
      targetId: 'vote1',
      before,
      after: {
        vote: closed,
        counts: [
          { id: 'yes', label: 'YES', count: 12 },
          { id: 'no', label: 'NO', count: 7 },
          { id: 'abst', label: 'ABST', count: 20 },
        ],
        winnerIds: ['yes'],
        tiedIds: [],
      },
    })
  })

  it('closes a 10 to 10 as a tie, with no winner, in the answer, the event and the audit', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(
      voteRow({ open: true, startedAt }) as never
    )
    fakeDbState.respond = (query) => {
      if (query.root === 'update' && query.table === votes) {
        return [voteRow({ open: false, startedAt, endedAt, maxWinners: 1 })]
      }
      if (query.root === 'select' && query.table === voteOptions) {
        return [optionRow('yes', 10), optionRow('no', 10)]
      }
      return []
    }

    const outcome = { winnerIds: [], tiedIds: ['yes', 'no'] }
    await expect(closeVote(adminEvent, 'event1', 'vote1')).resolves.toMatchObject(outcome)
    expect(emitVoteClosed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(outcome))
    expect(argOf(auditInserts()[0], 'values')).toMatchObject({ after: outcome })
  })

  it('still reports the close when the audit insert fails', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(
      voteRow({ open: true, startedAt }) as never
    )
    const closed = voteRow({ open: false, startedAt, endedAt })
    fakeDbState.respond = (query) => {
      if (query.root === 'update' && query.table === votes) return [closed]
      if (query.root === 'select' && query.table === voteOptions) return [optionRow('yes', 12)]
      return []
    }
    failAuditInsert()

    await expect(closeVote(adminEvent, 'event1', 'vote1')).resolves.toEqual({
      ...closed,
      winnerIds: ['yes'],
      tiedIds: [],
    })

    expect(emitVoteClosed).toHaveBeenCalledTimes(1)
    expect(auditInserts()).toHaveLength(1)
    expect(logError).toHaveBeenCalledWith(
      'audit.write',
      expect.any(Error),
      { action: 'vote.close', targetType: 'vote', targetId: 'vote1' },
      adminEvent
    )
  })

  it('answers 409 when another request closed it first', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow({ open: true }) as never)
    fakeDbState.respond = () => []

    await expect(closeVote(adminEvent, 'event1', 'vote1')).rejects.toMatchObject({
      statusCode: 409,
      data: { messageKey: 'voteAlreadyClosed' },
    })
    expect(emitVoteClosed).not.toHaveBeenCalled()
    expect(auditInserts()).toHaveLength(0)
  })

  it('answers 400 for a vote that is not open', async () => {
    vi.mocked(requireVoteInAdminScope).mockResolvedValue(voteRow() as never)

    await expect(closeVote(adminEvent, 'event1', 'vote1')).rejects.toMatchObject({
      statusCode: 400,
      data: { messageKey: 'voteAlreadyClosed' },
    })
    expect(fakeDbState.queries).toHaveLength(0)
  })
})
