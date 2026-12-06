import { beforeEach, describe, expect, it, vi } from 'vitest'
import { events } from '~~/server/db/schema'
import { deleteBannerFileIfUnused } from '~~/server/utils/bannerCleanup'
import { deleteBannerFile } from '~~/server/utils/bannerPaths'
import { logError } from '~~/server/utils/logger'
import { argOf, fakeDbState, renderSql, resetFakeDb } from '../helpers/fakeDb'

vi.mock('~~/server/db', async () => (await import('../helpers/fakeDb')).fakeDbModule)
vi.mock('~~/server/utils/bannerPaths', () => ({ deleteBannerFile: vi.fn() }))
vi.mock('~~/server/utils/logger', () => ({ logError: vi.fn(), logInfo: vi.fn(), logWarn: vi.fn() }))

const BANNER = '/banners/event-evt1-0123456789ab.webp'

beforeEach(() => {
  resetFakeDb()
})

describe('deleteBannerFileIfUnused', () => {
  it('deletes a banner no event uses any more', async () => {
    await deleteBannerFileIfUnused(BANNER)

    const [check] = fakeDbState.queries
    expect(check).toMatchObject({ root: 'select', table: events })
    expect(renderSql(argOf(check, 'where'))).toMatchObject({
      sql: '("events"."banner" = $1 and "events"."deleted_at" is null)',
      params: [BANNER],
    })
    expect(deleteBannerFile).toHaveBeenCalledExactlyOnceWith(BANNER)
  })

  it('keeps a banner another event still shows', async () => {
    fakeDbState.respond = () => [{ id: 'evt2' }]

    await deleteBannerFileIfUnused(BANNER)

    expect(deleteBannerFile).not.toHaveBeenCalled()
  })

  it('keeps the file and does not throw when the check fails', async () => {
    fakeDbState.respond = () => {
      throw new Error('db down')
    }

    await expect(deleteBannerFileIfUnused(BANNER)).resolves.toBeUndefined()

    expect(deleteBannerFile).not.toHaveBeenCalled()
    expect(logError).toHaveBeenCalledWith('banner.cleanup', expect.any(Error), {
      publicPath: BANNER,
    })
  })
})
