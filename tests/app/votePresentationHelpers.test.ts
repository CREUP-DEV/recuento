import { describe, expect, it } from 'vitest'
import {
  describeAppError,
  getErrorDescriptionKey,
  getErrorPageMessageKey,
  getErrorStatus,
} from '@/utils/errorDescriptions'
import {
  describeVoteStatusForScreenReader,
  shouldAnnounceVoteStatus,
  voteAnnouncementKey,
} from '@/utils/voteAnnouncements'
import { orderVoteOptionsForDisplay, roundVotePercentages } from '@/utils/votePercentages'

describe('roundVotePercentages', () => {
  it('adds up to 100 with the largest remainders rounded up', () => {
    expect(roundVotePercentages([1, 1, 1])).toEqual([34, 33, 33])
    expect(roundVotePercentages([2, 1])).toEqual([67, 33])
  })

  it('is all zeros when nothing was cast', () => {
    expect(roundVotePercentages([0, 0])).toEqual([0, 0])
  })
})

describe('orderVoteOptionsForDisplay', () => {
  const options = [{ count: 1 }, { count: 3 }, { count: 2 }]

  it('keeps the order of an open vote and ranks a closed one', () => {
    expect(orderVoteOptionsForDisplay(options, true).map((o) => o.count)).toEqual([1, 3, 2])
    expect(orderVoteOptionsForDisplay(options, false).map((o) => o.count)).toEqual([3, 2, 1])
  })
})

describe('describeVoteStatusForScreenReader', () => {
  const calls: unknown[] = []
  const translate = (key: string, named: Record<string, unknown>, plural: number) => {
    calls.push({ key, named, plural })
    return `${key}:${JSON.stringify(named)}:${plural}`
  }
  const joinList = (items: string[]) => items.join(' y ')

  it('announces an opened vote', () => {
    expect(describeVoteStatusForScreenReader(true, ['A'], [], translate, joinList)).toBe(
      'accessibility.voteOpenedAnnouncement:{}:1'
    )
  })

  it('announces a close without winners', () => {
    expect(describeVoteStatusForScreenReader(false, [], [], translate, joinList)).toBe(
      'accessibility.voteClosedAnnouncement:{}:1'
    )
  })

  it('announces the winners with the plural form for their number', () => {
    expect(describeVoteStatusForScreenReader(false, ['A', 'B'], [], translate, joinList)).toBe(
      'accessibility.voteClosedWinnersAnnouncement:{"winners":"A y B"}:2'
    )
  })

  it('announces a tie instead of winners', () => {
    expect(describeVoteStatusForScreenReader(false, [], ['Sí', 'No'], translate, joinList)).toBe(
      'accessibility.voteClosedAnnouncement:{}:1. accessibility.tieAnnouncement:{"options":"Sí y No"}:1'
    )
  })

  it('announces a tie for the last place after the winners', () => {
    expect(describeVoteStatusForScreenReader(false, ['A'], ['B', 'C'], translate, joinList)).toBe(
      'accessibility.voteClosedWinnersAnnouncement:{"winners":"A"}:1. accessibility.tieAnnouncement:{"options":"B y C"}:1'
    )
  })
})

describe('vote status announcement timing', () => {
  const announcesOn = (previous: string | null, next: string | null) =>
    shouldAnnounceVoteStatus(previous, next)

  it('stays silent while the vote loads (client navigation, retry)', () => {
    const before = voteAnnouncementKey(false, false, [])
    const loadedOpen = voteAnnouncementKey(true, true, [])
    const loadedClosed = voteAnnouncementKey(true, false, ['A'])

    expect(announcesOn(before, loadedOpen)).toBe(false)
    expect(announcesOn(before, loadedClosed)).toBe(false)
  })

  it('announces a close, its winners and a reopening', () => {
    const open = voteAnnouncementKey(true, true, [])
    const closed = voteAnnouncementKey(true, false, [])
    const closedWithWinner = voteAnnouncementKey(true, false, ['A'])

    expect(announcesOn(open, closed)).toBe(true)
    expect(announcesOn(closed, closedWithWinner)).toBe(true)
    expect(announcesOn(closedWithWinner, open)).toBe(true)
  })

  it('announces a correction that turns a win into a tie', () => {
    const won = voteAnnouncementKey(true, false, ['A', 'B'])
    const tied = voteAnnouncementKey(true, false, [], ['A', 'B'])
    expect(announcesOn(won, tied)).toBe(true)
  })

  it('stays silent when nothing it announces changed', () => {
    const open = voteAnnouncementKey(true, true, [])
    expect(announcesOn(open, voteAnnouncementKey(true, true, ['ignored while open']))).toBe(false)
  })
})

describe('error descriptions', () => {
  const translate = (key: string) => `t:${key}`
  const known = new Set(['errors.voteNotFound'])
  const hasKey = (key: string) => known.has(key)

  it('describes a page 404 with its own message and a not-found title', () => {
    expect(
      describeAppError(
        { status: 404, data: { messageKey: 'errors.voteNotFound' } },
        translate,
        hasKey
      )
    ).toEqual({
      status: 404,
      title: 't:common.notFound',
      description: 't:errors.voteNotFound',
    })
  })

  it('never shows a raw message: a render error gets the generic description', () => {
    expect(describeAppError(new Error('Cannot read x of undefined'), translate, hasKey)).toEqual({
      status: undefined,
      title: 't:common.error',
      description: 't:errors.genericDescription',
    })
  })

  it('uses the fallback status when the error has none', () => {
    expect(describeAppError({}, translate, hasKey, 500).description).toBe(
      't:errors.serverDescription'
    )
  })

  it('maps a status to a translated description key', () => {
    expect(getErrorDescriptionKey(404)).toBe('errors.notFoundDescription')
    expect(getErrorDescriptionKey(403)).toBe('errors.forbiddenDescription')
    expect(getErrorDescriptionKey(503)).toBe('errors.serverDescription')
    expect(getErrorDescriptionKey(undefined)).toBe('errors.genericDescription')
    expect(getErrorDescriptionKey(400)).toBe('errors.genericDescription')
  })

  it('reads status or the deprecated statusCode', () => {
    expect(getErrorStatus({ status: 404 })).toBe(404)
    expect(getErrorStatus({ statusCode: 500 })).toBe(500)
    expect(getErrorStatus(new Error('boom'))).toBeUndefined()
  })

  it('only trusts errors.* message keys set by a page', () => {
    expect(getErrorPageMessageKey({ data: { messageKey: 'errors.voteNotFound' } })).toBe(
      'errors.voteNotFound'
    )
    // An API error's key (apiErrors namespace, bare) never reaches the page.
    expect(getErrorPageMessageKey({ data: { messageKey: 'voteNotFound' } })).toBeUndefined()
    expect(getErrorPageMessageKey({ message: 'raw' })).toBeUndefined()
    expect(
      getErrorPageMessageKey({ data: JSON.stringify({ messageKey: 'errors.eventNotFound' }) })
    ).toBe('errors.eventNotFound')
  })
})
