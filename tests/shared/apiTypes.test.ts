import { describe, expectTypeOf, it } from 'vitest'
import type { useOptimisticCounts } from '~~/app/composables/useOptimisticCounts'
import type { changeOptionCount, setOptionCount } from '~~/server/utils/voteCounting'
import type {
  AdminOptionCountDto,
  AdminVoteClosedDto,
  AdminVoteOpenedDto,
  JsonSerialized,
} from '~~/shared/types/api'

// Type-level checks, enforced by `tsc -p tsconfig.scripts.json` (pnpm verify):
// at run time expectTypeOf does nothing. They pin the DTOs the admin panel
// types its count and open/close requests with to what the server returns.

type CountSend = Parameters<ReturnType<typeof useOptimisticCounts>['change']>[2]
type CountSendResult = Awaited<ReturnType<CountSend>>

describe('admin count DTO', () => {
  it('carries the stored count and version', () => {
    expectTypeOf<AdminOptionCountDto['count']>().toEqualTypeOf<number>()
    expectTypeOf<AdminOptionCountDto['version']>().toEqualTypeOf<number>()
  })

  it('also describes set-count, which returns the same row as +1/-1', () => {
    expectTypeOf<Awaited<ReturnType<typeof setOptionCount>>>().toEqualTypeOf<
      Awaited<ReturnType<typeof changeOptionCount>>
    >()
  })

  it('serializes dates as strings', () => {
    expectTypeOf<AdminOptionCountDto['createdAt']>().toEqualTypeOf<string>()
  })

  it('is what useOptimisticCounts expects a count request to resolve to', () => {
    expectTypeOf<AdminOptionCountDto>().toExtend<CountSendResult>()
  })
})

describe('admin open/close DTOs', () => {
  it('serializes the vote dates as strings', () => {
    expectTypeOf<AdminVoteOpenedDto['startedAt']>().toEqualTypeOf<string | null>()
    expectTypeOf<AdminVoteClosedDto['endedAt']>().toEqualTypeOf<string | null>()
  })

  it('only the close response carries the winners', () => {
    expectTypeOf<AdminVoteClosedDto['winnerIds']>().toEqualTypeOf<string[]>()
    expectTypeOf<AdminVoteClosedDto['tiedIds']>().toEqualTypeOf<string[]>()
    expectTypeOf<AdminVoteOpenedDto>().not.toHaveProperty('winnerIds')
  })
})

describe('JsonSerialized', () => {
  it('turns nested dates into strings and keeps the rest', () => {
    expectTypeOf<
      JsonSerialized<{ at: Date; list: { at: Date | null }[]; n: number }>
    >().toEqualTypeOf<{ at: string; list: { at: string | null }[]; n: number }>()
  })
})
