import { createApp, createRouter, toWebHandler } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { db } from '~~/server/db'
import { saveBannerImage } from '~~/server/utils/adminImageUpload'
import { deleteBannerFileIfUnused } from '~~/server/utils/bannerCleanup'
import uploadBanner from '~~/server/api/admin/events/[id]/banner.post'

vi.mock('~~/server/db', () => ({ db: { select: vi.fn(), update: vi.fn() } }))
vi.mock('~~/server/utils/adminImageUpload', () => ({ saveBannerImage: vi.fn() }))
vi.mock('~~/server/utils/bannerCleanup', () => ({ deleteBannerFileIfUnused: vi.fn() }))
vi.mock('~~/server/utils/sseManager', () => ({ emitContentChanged: vi.fn() }))

const dbMock = vi.mocked(db)
const saveMock = vi.mocked(saveBannerImage)
const deleteMock = vi.mocked(deleteBannerFileIfUnused)

// Awaitable stand-in for a Drizzle query builder.
function query(result: unknown, { reject = false } = {}): never {
  const builder: unknown = new Proxy(() => undefined, {
    get(_target, prop) {
      if (prop === 'then') {
        const settled = reject ? Promise.reject(result) : Promise.resolve(result)
        return settled.then.bind(settled)
      }
      return () => builder
    },
  })
  return builder as never
}

async function post(form: FormData) {
  const app = createApp()
  const router = createRouter().post('/api/admin/events/:id/banner', uploadBanner)
  app.use(router)
  const response = await toWebHandler(app)(
    new Request('http://localhost/api/admin/events/evt_1/banner', { method: 'POST', body: form })
  )
  return { status: response.status, json: await response.json().catch(() => undefined) }
}

function imageForm() {
  const form = new FormData()
  // The image is not the first part.
  form.append('note', 'irrelevant')
  form.append('file', new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'banner.png')
  return form
}

beforeEach(() => {
  dbMock.select.mockReset()
  dbMock.update.mockReset()
  saveMock.mockReset()
  deleteMock.mockReset()
})

function withEvent(banner: string | null) {
  dbMock.select.mockReturnValueOnce(query([{ id: 'evt_1', banner }]))
}

describe('POST /api/admin/events/:id/banner', () => {
  it("stores the part named 'file', named after the event id", async () => {
    withEvent(null)
    saveMock.mockResolvedValueOnce('/banners/event-evt_1-aaaaaaaaaaaa.webp')
    dbMock.update.mockReturnValueOnce(query([]))

    const res = await post(imageForm())

    expect(res.status).toBe(200)
    // Never the slug: another event can take it over after a rename.
    expect(saveMock).toHaveBeenCalledWith(
      expect.objectContaining({ filename: 'banner.png', prefix: 'event-evt_1' })
    )
    expect(res.json).toEqual({
      data: { storagePath: '/banners/event-evt_1-aaaaaaaaaaaa.webp' },
    })
    expect(deleteMock).not.toHaveBeenCalled()
  })

  it('deletes the banner it replaces unless another event still uses it', async () => {
    withEvent('/banners/event-asamblea-old000000000.webp')
    saveMock.mockResolvedValueOnce('/banners/event-asamblea-new000000000.webp')
    dbMock.update.mockReturnValueOnce(query([]))

    await post(imageForm())

    expect(deleteMock).toHaveBeenCalledExactlyOnceWith('/banners/event-asamblea-old000000000.webp')
  })

  it('keeps the file when the same image is uploaded again', async () => {
    withEvent('/banners/event-asamblea-same00000000.webp')
    saveMock.mockResolvedValueOnce('/banners/event-asamblea-same00000000.webp')
    dbMock.update.mockReturnValueOnce(query([]))

    await post(imageForm())

    expect(deleteMock).not.toHaveBeenCalled()
  })

  it('removes the new file and keeps the old one when the update fails', async () => {
    withEvent('/banners/event-asamblea-old000000000.webp')
    saveMock.mockResolvedValueOnce('/banners/event-asamblea-new000000000.webp')
    dbMock.update.mockReturnValueOnce(query(new Error('db down'), { reject: true }))

    const res = await post(imageForm())

    expect(res.status).toBe(500)
    expect(deleteMock).toHaveBeenCalledExactlyOnceWith('/banners/event-asamblea-new000000000.webp')
  })

  it('answers 400 when no part is named file', async () => {
    withEvent(null)
    const form = new FormData()
    form.append('image', new Blob([new Uint8Array([1])]), 'banner.png')

    const res = await post(form)

    expect(res.status).toBe(400)
    expect(res.json).toMatchObject({ data: { messageKey: 'bannerInvalidFile' } })
    expect(saveMock).not.toHaveBeenCalled()
  })
})
