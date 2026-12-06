import { describe, expect, it, vi } from 'vitest'

const sharpState = vi.hoisted(() => ({
  loads: 0,
  cache: vi.fn(),
  concurrency: vi.fn(),
  // Every image fails to decode: these tests only care about loading.
  create: vi.fn(() => ({ metadata: () => Promise.reject(new Error('not an image')) })),
}))

vi.mock('sharp', () => {
  sharpState.loads++
  return {
    default: Object.assign(sharpState.create, {
      cache: sharpState.cache,
      concurrency: sharpState.concurrency,
    }),
  }
})
vi.mock('~~/server/utils/logger', () => ({ logError: vi.fn() }))

describe('sharp loading', () => {
  it('loads sharp on the first upload only, set up once', async () => {
    const { saveBannerImage } = await import('~~/server/utils/adminImageUpload')
    await import('~~/server/utils/bannerPaths')
    expect(sharpState.loads).toBe(0)

    const upload = () =>
      saveBannerImage({ data: Buffer.from('x'), filename: 'a.png', prefix: 'event-a' })
    await expect(upload()).rejects.toMatchObject({ data: { messageKey: 'bannerInvalidFile' } })
    await expect(upload()).rejects.toMatchObject({ data: { messageKey: 'bannerInvalidFile' } })

    expect(sharpState.loads).toBe(1)
    expect(sharpState.create).toHaveBeenCalledTimes(2)
    expect(sharpState.cache).toHaveBeenCalledExactlyOnceWith(false)
    expect(sharpState.concurrency).toHaveBeenCalledExactlyOnceWith(1)
  })
})
