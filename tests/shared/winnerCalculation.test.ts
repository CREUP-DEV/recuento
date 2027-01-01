import { describe, expect, it } from 'vitest'
import { calculateWinners, type WinnerInput } from '~~/shared/utils/winnerCalculation'

type Counts = Record<string, number | [number, false]>

/** Build options from `{ id: count }`; `[count, false]` marks an option that cannot win. */
function opts(counts: Counts): WinnerInput[] {
  return Object.entries(counts).map(([id, value]) =>
    Array.isArray(value)
      ? { id, count: value[0], canWin: false }
      : { id, count: value, canWin: true }
  )
}

interface Case {
  name: string
  options: WinnerInput[]
  minimumVotes: number | null
  maxWinners: number | null
  winners: string[]
  /** Options tied for the last place; none when left out. */
  tied?: string[]
  reached: string[]
}

function check({ options, minimumVotes, maxWinners, winners, tied = [], reached }: Case) {
  const result = calculateWinners(options, minimumVotes, maxWinners)
  expect(result.winnerIds).toEqual(new Set(winners))
  expect(result.tiedIds).toEqual(new Set(tied))
  expect(result.thresholdReachedIds).toEqual(new Set(reached))
}

describe('calculateWinners', () => {
  describe('regressions fixed in c356916', () => {
    it.each<Case>([
      {
        name: 'zero-vote options never fill the free slots when maxWinners exceeds the options with votes',
        options: opts({ a: 5, b: 0, c: 0 }),
        minimumVotes: null,
        maxWinners: 2,
        winners: ['a'],
        reached: [],
      },
      {
        name: 'zero-vote options do not win when only one option has votes and maxWinners is large',
        options: opts({ z1: 0, z2: 0, a: 1, z3: 0 }),
        minimumVotes: null,
        maxWinners: 10,
        winners: ['a'],
        reached: [],
      },
      {
        name: 'maxWinners 0 without a minimum gives no winners',
        options: opts({ a: 5, b: 3 }),
        minimumVotes: null,
        maxWinners: 0,
        winners: [],
        reached: [],
      },
      {
        name: 'maxWinners 0 with a minimum gives no winners but keeps the threshold marks',
        options: opts({ a: 5, b: 3, c: 1 }),
        minimumVotes: 2,
        maxWinners: 0,
        winners: [],
        reached: ['a', 'b'],
      },
    ])('$name', check)
  })

  describe('without minimumVotes or maxWinners', () => {
    it.each<Case>([
      {
        name: 'the single top option wins',
        options: opts({ a: 1, b: 7, c: 3 }),
        minimumVotes: null,
        maxWinners: null,
        winners: ['b'],
        reached: [],
      },
      {
        name: 'options level at the top are tied and none wins',
        options: opts({ a: 2, b: 4, c: 4 }),
        minimumVotes: null,
        maxWinners: null,
        winners: [],
        tied: ['b', 'c'],
        reached: [],
      },
      {
        name: 'every option level is a tie with no winner',
        options: opts({ a: 3, b: 3, c: 3 }),
        minimumVotes: null,
        maxWinners: null,
        winners: [],
        tied: ['a', 'b', 'c'],
        reached: [],
      },
      {
        name: 'a top option that cannot win is skipped for the next eligible one',
        options: opts({ blank: [10, false], a: 4, b: 2 }),
        minimumVotes: null,
        maxWinners: null,
        winners: ['a'],
        reached: [],
      },
      {
        name: 'no winners when every option has zero votes',
        options: opts({ a: 0, b: 0 }),
        minimumVotes: null,
        maxWinners: null,
        winners: [],
        reached: [],
      },
      {
        name: 'no winners when only options that cannot win have votes',
        options: opts({ blank: [5, false], a: 0 }),
        minimumVotes: null,
        maxWinners: null,
        winners: [],
        reached: [],
      },
      {
        name: 'no winners when no option can win',
        options: opts({ a: [5, false], b: [3, false] }),
        minimumVotes: null,
        maxWinners: null,
        winners: [],
        reached: [],
      },
      {
        name: 'no winners for an empty option list',
        options: [],
        minimumVotes: null,
        maxWinners: null,
        winners: [],
        reached: [],
      },
      {
        name: 'negative counts never win',
        options: opts({ a: -1, b: 0 }),
        minimumVotes: null,
        maxWinners: null,
        winners: [],
        reached: [],
      },
    ])('$name', check)
  })

  describe('with maxWinners only', () => {
    it.each<Case>([
      {
        name: 'the top N win (input unsorted)',
        options: opts({ low: 1, mid: 3, top: 9, high: 5 }),
        minimumVotes: null,
        maxWinners: 2,
        winners: ['top', 'high'],
        reached: [],
      },
      {
        name: 'a tie at the cut leaves the options above it as the only winners',
        options: opts({ d: 1, b: 3, a: 5, c: 3 }),
        minimumVotes: null,
        maxWinners: 2,
        winners: ['a'],
        tied: ['b', 'c'],
        reached: [],
      },
      {
        name: 'a tie below the cut does not widen it',
        options: opts({ a: 5, b: 4, c: 1, d: 1 }),
        minimumVotes: null,
        maxWinners: 2,
        winners: ['a', 'b'],
        reached: [],
      },
      {
        name: 'all level with maxWinners 1 is a tie',
        options: opts({ a: 2, b: 2, c: 2 }),
        minimumVotes: null,
        maxWinners: 1,
        winners: [],
        tied: ['a', 'b', 'c'],
        reached: [],
      },
      {
        name: 'maxWinners larger than the pool lets every option with votes win',
        options: opts({ a: 4, b: 1 }),
        minimumVotes: null,
        maxWinners: 5,
        winners: ['a', 'b'],
        reached: [],
      },
      {
        name: 'options that cannot win do not take a slot',
        options: opts({ blank: [20, false], a: 5, b: 3, c: 1 }),
        minimumVotes: null,
        maxWinners: 2,
        winners: ['a', 'b'],
        reached: [],
      },
      {
        name: 'all zero votes gives no winners',
        options: opts({ a: 0, b: 0, c: 0 }),
        minimumVotes: null,
        maxWinners: 2,
        winners: [],
        reached: [],
      },
      {
        name: 'negative counts are excluded',
        options: opts({ a: 2, b: -3 }),
        minimumVotes: null,
        maxWinners: 2,
        winners: ['a'],
        reached: [],
      },
    ])('$name', check)
  })

  describe('with minimumVotes', () => {
    it.each<Case>([
      {
        name: 'every option at or above the threshold wins (exact threshold included)',
        options: opts({ a: 2, b: 3, c: 4 }),
        minimumVotes: 3,
        maxWinners: null,
        winners: ['b', 'c'],
        reached: ['b', 'c'],
      },
      {
        name: 'an option that cannot win is in neither set even above the threshold',
        options: opts({ blank: [9, false], a: 5, b: 1 }),
        minimumVotes: 2,
        maxWinners: null,
        winners: ['a'],
        reached: ['a'],
      },
      {
        name: 'nobody reaching the threshold gives empty sets',
        options: opts({ a: 4, b: 3 }),
        minimumVotes: 5,
        maxWinners: null,
        winners: [],
        reached: [],
      },
      {
        name: 'all zero votes gives empty sets',
        options: opts({ a: 0, b: 0 }),
        minimumVotes: 1,
        maxWinners: 1,
        winners: [],
        reached: [],
      },
      {
        name: 'empty option list gives empty sets',
        options: [],
        minimumVotes: 1,
        maxWinners: 1,
        winners: [],
        reached: [],
      },
    ])('$name', check)
  })

  describe('with minimumVotes and maxWinners', () => {
    it.each<Case>([
      {
        name: 'a pool smaller than maxWinners wins entirely',
        options: opts({ a: 5, b: 3, c: 1 }),
        minimumVotes: 3,
        maxWinners: 3,
        winners: ['a', 'b'],
        reached: ['a', 'b'],
      },
      {
        name: 'a pool equal to maxWinners wins entirely, even with different counts',
        options: opts({ a: 5, b: 3, c: 1 }),
        minimumVotes: 3,
        maxWinners: 2,
        winners: ['a', 'b'],
        reached: ['a', 'b'],
      },
      {
        name: 'a pool larger than maxWinners keeps the top N (input unsorted)',
        options: opts({ c: 3, a: 7, d: 2, b: 5 }),
        minimumVotes: 2,
        maxWinners: 2,
        winners: ['a', 'b'],
        reached: ['a', 'b', 'c', 'd'],
      },
      {
        name: 'a tie at the cut of the pool leaves the options above it as the only winners',
        options: opts({ a: 7, b: 4, c: 4, d: 2 }),
        minimumVotes: 2,
        maxWinners: 2,
        winners: ['a'],
        tied: ['b', 'c'],
        reached: ['a', 'b', 'c', 'd'],
      },
      {
        name: 'all level above the threshold with maxWinners 1 is a tie',
        options: opts({ a: 3, b: 3, c: 3 }),
        minimumVotes: 1,
        maxWinners: 1,
        winners: [],
        tied: ['a', 'b', 'c'],
        reached: ['a', 'b', 'c'],
      },
      {
        name: 'options below the threshold never win even if slots are free',
        options: opts({ a: 6, b: 1 }),
        minimumVotes: 2,
        maxWinners: 5,
        winners: ['a'],
        reached: ['a'],
      },
      {
        name: 'options that cannot win neither reach the threshold nor take a slot',
        options: opts({ blank: [30, false], a: 5, b: 4, c: 3 }),
        minimumVotes: 3,
        maxWinners: 2,
        winners: ['a', 'b'],
        reached: ['a', 'b', 'c'],
      },
    ])('$name', check)
  })

  describe('ties seen in the room', () => {
    it.each<Case>([
      {
        name: 'yes 10, no 10 with one winner is a tie, not two winners',
        options: opts({ yes: 10, no: 10, blank: [3, false] }),
        minimumVotes: null,
        maxWinners: 1,
        winners: [],
        tied: ['yes', 'no'],
        reached: [],
      },
      {
        name: 'yes 10, no 10 with no settings is a tie too',
        options: opts({ yes: 10, no: 10 }),
        minimumVotes: null,
        maxWinners: null,
        winners: [],
        tied: ['yes', 'no'],
        reached: [],
      },
      {
        name: 'a blank count level with the winner does not tie when it does not count',
        options: opts({ yes: 10, no: 8, blank: [10, false] }),
        minimumVotes: null,
        maxWinners: 1,
        winners: ['yes'],
        reached: [],
      },
      {
        name: 'as many level options as places all win',
        options: opts({ a: 5, b: 5, c: 1 }),
        minimumVotes: null,
        maxWinners: 2,
        winners: ['a', 'b'],
        reached: [],
      },
      {
        name: 'level options win together when only a minimum is set',
        options: opts({ a: 5, b: 5, c: 1 }),
        minimumVotes: 5,
        maxWinners: null,
        winners: ['a', 'b'],
        reached: ['a', 'b'],
      },
    ])('$name', check)
  })

  // Validation (zod min(1), DB CHECK > 0, local.vue guard) forbids these inputs.
  // They pin the current behaviour so a change to it is deliberate.
  describe('out-of-contract inputs (current behaviour)', () => {
    it.each<Case>([
      {
        name: 'minimumVotes 0 lets zero-vote options reach the threshold and win',
        options: opts({ a: 0, b: 0, blank: [0, false] }),
        minimumVotes: 0,
        maxWinners: null,
        winners: ['a', 'b'],
        reached: ['a', 'b'],
      },
      {
        name: 'a negative minimumVotes lets every eligible option win',
        options: opts({ a: 2, b: 0 }),
        minimumVotes: -1,
        maxWinners: null,
        winners: ['a', 'b'],
        reached: ['a', 'b'],
      },
      {
        name: 'a negative maxWinners without a minimum gives no winners',
        options: opts({ a: 5, b: 3 }),
        minimumVotes: null,
        maxWinners: -1,
        winners: [],
        reached: [],
      },
      {
        name: 'a negative maxWinners with a minimum gives no winners',
        options: opts({ a: 5, b: 3 }),
        minimumVotes: 1,
        maxWinners: -1,
        winners: [],
        reached: ['a', 'b'],
      },
    ])('$name', check)
  })

  it('does not mutate or reorder the input', () => {
    const options = opts({ c: 1, a: 9, b: 5 })
    const snapshot = structuredClone(options)
    calculateWinners(options, null, 1)
    calculateWinners(options, 2, 1)
    expect(options).toEqual(snapshot)
  })
})
