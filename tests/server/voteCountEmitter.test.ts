import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// Loaded once during collection: the module under test is re-imported for
// every test, and a cold first import of drizzle can approach the 5 s timeout.
import '~~/server/db/schema'

interface Row {
  eventId: string
  minimumVotes: number | null
  maxWinners: number | null
  confettiEnabled: boolean
  optionId: string | null
  label: string | null
  color: string | null
  count: number | null
  version: number | null
  canWin: boolean | null
}

interface Deferred {
  resolve: (rows: Row[]) => void
  reject: (error: unknown) => void
}

const mocks = vi.hoisted(() => ({
  select: vi.fn(),
  emitVoteUpdate: vi.fn(),
  logError: vi.fn(),
  // One deferred query per run, in start order.
  queries: [] as Deferred[],
}))

vi.mock('~~/server/db', () => ({ db: { select: mocks.select } }))
vi.mock('~~/server/utils/sseManager', () => ({ emitVoteUpdate: mocks.emitVoteUpdate }))
vi.mock('~~/server/utils/logger', () => ({ logError: mocks.logError }))

type VoteCountEmitter = typeof import('~~/server/utils/voteCountEmitter')

let emitter: VoteCountEmitter

function installQueryChain() {
  mocks.select.mockImplementation(() => {
    const chain = {
      from: () => chain,
      innerJoin: () => chain,
      leftJoin: () => chain,
      where: () => chain,
      orderBy: () =>
        new Promise<Row[]>((resolve, reject) => {
          mocks.queries.push({ resolve, reject })
        }),
    }
    return chain
  })
}

function row(overrides: Partial<Row> = {}): Row {
  return {
    eventId: 'event1',
    minimumVotes: null,
    maxWinners: 1,
    confettiEnabled: true,
    optionId: 'opt1',
    label: 'Sí',
    color: '#00ff00',
    count: 5,
    version: 7,
    canWin: true,
    ...overrides,
  }
}

async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

/** Schedules an emit for `voteId` and lets its debounce fire, starting a run. */
async function startRun(voteId = 'vote1') {
  emitter.emitVoteCountUpdate(voteId)
  await vi.advanceTimersByTimeAsync(50)
  return mocks.queries[mocks.queries.length - 1]!
}

function emittedCounts() {
  return mocks.emitVoteUpdate.mock.calls.map((call) => call[0].options[0]?.count)
}

beforeEach(async () => {
  mocks.select.mockReset()
  mocks.emitVoteUpdate.mockReset()
  mocks.logError.mockReset()
  mocks.queries.length = 0
  installQueryChain()
  // runCounter and the run maps live at module level: reload it.
  vi.resetModules()
  emitter = await import('~~/server/utils/voteCountEmitter')
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('emitVoteCountUpdate debounce', () => {
  it('runs one query for several calls within 50 ms', async () => {
    emitter.emitVoteCountUpdate('vote1')
    await vi.advanceTimersByTimeAsync(10)
    emitter.emitVoteCountUpdate('vote1')
    emitter.emitVoteCountUpdate('vote1')
    await vi.advanceTimersByTimeAsync(49)
    expect(mocks.select).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(1)
    expect(mocks.select).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(200)
    expect(mocks.select).toHaveBeenCalledTimes(1)
  })

  it('restarts the 50 ms window on every call', async () => {
    emitter.emitVoteCountUpdate('vote1')
    await vi.advanceTimersByTimeAsync(40)
    emitter.emitVoteCountUpdate('vote1')
    await vi.advanceTimersByTimeAsync(40)
    expect(mocks.select).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(10)
    expect(mocks.select).toHaveBeenCalledTimes(1)
  })

  it('debounces each vote independently', async () => {
    emitter.emitVoteCountUpdate('vote1')
    emitter.emitVoteCountUpdate('vote2')
    await vi.advanceTimersByTimeAsync(50)
    expect(mocks.select).toHaveBeenCalledTimes(2)
  })

  it('emits the latest counts with the event payload shape', async () => {
    const query = await startRun('vote1')
    query.resolve([
      row({ optionId: 'opt1', count: 5, version: 7, minimumVotes: 5 }),
      row({
        optionId: 'opt2',
        label: 'No',
        color: null,
        count: 4,
        version: 2,
        canWin: null,
        minimumVotes: 5,
      }),
      row({ optionId: 'opt3', label: 'Abs', count: 9, version: 1, canWin: false, minimumVotes: 5 }),
    ])
    await flush()

    expect(mocks.emitVoteUpdate).toHaveBeenCalledTimes(1)
    expect(mocks.emitVoteUpdate).toHaveBeenCalledWith({
      type: 'vote-count-update',
      voteId: 'vote1',
      eventId: 'event1',
      minimumVotes: 5,
      maxWinners: 1,
      confettiEnabled: true,
      options: [
        {
          id: 'opt1',
          label: 'Sí',
          color: '#00ff00',
          count: 5,
          version: 7,
          canWin: true,
          thresholdReached: true,
        },
        {
          id: 'opt2',
          label: 'No',
          color: null,
          count: 4,
          version: 2,
          canWin: true,
          thresholdReached: false,
        },
        {
          id: 'opt3',
          label: 'Abs',
          color: '#00ff00',
          count: 9,
          version: 1,
          canWin: false,
          thresholdReached: false,
        },
      ],
    })
  })

  it('never reaches the threshold without a minimum and emits no options for a vote without any', async () => {
    let query = await startRun('vote1')
    query.resolve([row({ minimumVotes: null, count: 1000 })])
    await flush()
    expect(mocks.emitVoteUpdate.mock.calls[0]![0].options[0].thresholdReached).toBe(false)

    query = await startRun('vote2')
    query.resolve([
      row({ optionId: null, label: null, color: null, count: null, version: null, canWin: null }),
    ])
    await flush()
    expect(mocks.emitVoteUpdate).toHaveBeenCalledTimes(2)
    expect(mocks.emitVoteUpdate.mock.calls[1]![0]).toMatchObject({ voteId: 'vote2', options: [] })
  })
})

describe('emitVoteCountUpdate overlapping runs', () => {
  it('drops an older run that finishes after a newer run emitted', async () => {
    const older = await startRun()
    const newer = await startRun()

    newer.resolve([row({ count: 6 })])
    await flush()
    older.resolve([row({ count: 5 })])
    await flush()

    expect(emittedCounts()).toEqual([6])
  })

  it('does not let a newer failed run silence an older successful one', async () => {
    const older = await startRun()
    const newer = await startRun()
    const error = new Error('query failed')

    newer.reject(error)
    await flush()
    older.resolve([row({ count: 5 })])
    await flush()

    expect(emittedCounts()).toEqual([5])
    expect(mocks.logError).toHaveBeenCalledTimes(1)
    expect(mocks.logError).toHaveBeenCalledWith('sse.voteCountUpdate', error, { voteId: 'vote1' })
  })

  it('does not let a newer pending run silence an older successful one', async () => {
    const older = await startRun()
    const newer = await startRun()

    older.resolve([row({ count: 5 })])
    await flush()
    expect(emittedCounts()).toEqual([5])

    newer.resolve([row({ count: 6 })])
    await flush()
    expect(emittedCounts()).toEqual([5, 6])
  })

  it('blocks older snapshots once a newer run finds the vote hidden or deleted', async () => {
    const older = await startRun()
    const newer = await startRun()

    newer.resolve([])
    await flush()
    expect(mocks.emitVoteUpdate).not.toHaveBeenCalled()

    older.resolve([row({ count: 5 })])
    await flush()
    expect(mocks.emitVoteUpdate).not.toHaveBeenCalled()
  })

  it('keeps blocking stale runs until every overlapping run has settled', async () => {
    const first = await startRun()
    const second = await startRun()
    const third = await startRun()

    third.resolve([row({ count: 7 })])
    await flush()
    second.reject(new Error('query failed'))
    await flush()
    // Clearing the settled marker before `first` finished would let it out.
    first.resolve([row({ count: 5 })])
    await flush()

    expect(emittedCounts()).toEqual([7])
  })

  it('drops both run entries for a vote once nothing is in flight', async () => {
    const older = await startRun()
    const newer = await startRun()
    // Spy only now: the debounce map also deletes 'vote1' when a run starts.
    const deleteSpy = vi.spyOn(Map.prototype, 'delete')
    const vote1Deletes = () =>
      deleteSpy.mock.calls.flatMap((call, i) =>
        call[0] === 'vote1' ? [deleteSpy.mock.contexts[i] as Map<string, number>] : []
      )

    newer.resolve([row({ count: 6 })])
    await flush()
    // One run still in flight: its entries must stay.
    expect(vote1Deletes()).toEqual([])

    older.resolve([row({ count: 5 })])
    await flush()
    const maps = vote1Deletes()
    expect(maps).toHaveLength(2)
    expect(maps[0]).not.toBe(maps[1])
    for (const map of maps) {
      expect(map).toBeInstanceOf(Map)
      expect(map.has('vote1')).toBe(false)
    }
  })

  it('lets later runs emit once earlier ones have settled', async () => {
    const older = await startRun()
    const newer = await startRun()
    newer.resolve([row({ count: 6 })])
    await flush()
    older.resolve([row({ count: 5 })])
    await flush()

    const next = await startRun()
    next.resolve([row({ count: 8 })])
    await flush()

    const hidden = await startRun()
    hidden.resolve([])
    await flush()
    const after = await startRun()
    after.resolve([row({ count: 9 })])
    await flush()

    expect(emittedCounts()).toEqual([6, 8, 9])
  })

  it('tracks settled runs per vote', async () => {
    const olderA = await startRun('voteA')
    const olderB = await startRun('voteB')
    const newerA = await startRun('voteA')

    newerA.resolve([row({ count: 2 })])
    await flush()
    olderB.resolve([row({ count: 1 })])
    await flush()
    olderA.resolve([row({ count: 0 })])
    await flush()

    expect(mocks.emitVoteUpdate.mock.calls.map((call) => call[0].voteId)).toEqual([
      'voteA',
      'voteB',
    ])
  })

  it('logs a failed run instead of throwing and keeps working afterwards', async () => {
    const failing = await startRun()
    const error = new Error('boom')
    failing.reject(error)
    await flush()

    expect(mocks.logError).toHaveBeenCalledWith('sse.voteCountUpdate', error, { voteId: 'vote1' })

    const next = await startRun()
    next.resolve([row({ count: 3 })])
    await flush()
    expect(emittedCounts()).toEqual([3])
  })
})
