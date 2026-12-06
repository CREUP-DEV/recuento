import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveBannerImage } from '~~/server/utils/adminImageUpload'

vi.mock('~~/server/utils/logger', () => ({ logError: vi.fn() }))

// The names stored banners get (served by server/routes/banners/[filename].ts).
const BANNER_PATH_RE = /^\/banners\/[\w-]+\.webp$/

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'recuento-banners-'))
  vi.stubEnv('APP_BANNERS_DIR', dir)
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function solidImage(
  width: number,
  height: number,
  format: 'png' | 'jpeg' | 'gif' = 'png',
  background = '#c81e3c'
) {
  return sharp({ create: { width, height, channels: 3, background } })
    .toFormat(format)
    .toBuffer()
}

async function storedSize(publicPath: string) {
  const file = join(dir, publicPath.replace('/banners/', ''))
  const { width, height, format } = await sharp(file).metadata()
  return { width, height, format }
}

describe('saveBannerImage', () => {
  it('crops a large image to 1400x400 WebP', async () => {
    const path = await saveBannerImage({
      data: await solidImage(3000, 1000),
      filename: 'banner.png',
      prefix: 'event-evt1',
    })

    expect(path).toMatch(BANNER_PATH_RE)
    expect(await storedSize(path)).toEqual({ width: 1400, height: 400, format: 'webp' })
  })

  it('never enlarges a small image', async () => {
    const path = await saveBannerImage({
      data: await solidImage(800, 200, 'jpeg'),
      filename: 'banner.jpg',
      prefix: 'event-evt1',
    })

    expect(await storedSize(path)).toEqual({ width: 800, height: 200, format: 'webp' })
  })

  it('resizes an animated image too', async () => {
    // Two different frames: the GIF encoder merges identical ones.
    const frames = await Promise.all([
      solidImage(2000, 1200, 'png', '#123456'),
      solidImage(2000, 1200, 'png', '#654321'),
    ])
    const animated = await sharp(frames, { join: { animated: true } })
      .gif()
      .toBuffer()
    expect((await sharp(animated).metadata()).pages).toBe(2)

    const path = await saveBannerImage({
      data: animated,
      filename: 'banner.gif',
      prefix: 'event-evt1',
    })

    const file = join(dir, path.replace('/banners/', ''))
    const metadata = await sharp(file, { animated: true }).metadata()
    expect(metadata.pages).toBe(2)
    expect(metadata.width).toBe(1400)
    expect(metadata.pageHeight).toBe(400)
  })

  it('names each content differently, so a stored file never changes', async () => {
    const first = await saveBannerImage({
      data: await solidImage(1400, 400),
      filename: 'a.png',
      prefix: 'event-evt1',
    })
    const second = await saveBannerImage({
      data: await solidImage(1400, 400, 'png', '#00ff00'),
      filename: 'a.png',
      prefix: 'event-evt1',
    })

    expect(first).not.toBe(second)
    expect(first).toMatch(/^\/banners\/event-evt1-[0-9a-f]{12}\.webp$/)
    expect(second).toMatch(BANNER_PATH_RE)
    expect((await readdir(dir)).sort()).toHaveLength(2)
  })

  it('never rewrites a stored file when the same image is uploaded again', async () => {
    const image = await solidImage(1400, 400)
    const first = await saveBannerImage({ data: image, filename: 'a.png', prefix: 'event-evt1' })
    // Stand-in for the bytes clients are loading under an immutable cache.
    const stored = join(dir, first.replace('/banners/', ''))
    const sentinel = Buffer.from('served bytes')
    await writeFile(stored, sentinel)

    const second = await saveBannerImage({ data: image, filename: 'b.png', prefix: 'event-evt1' })

    expect(second).toBe(first)
    expect((await readFile(stored)).equals(sentinel)).toBe(true)
  })

  it('rejects an SVG renamed .png by its content', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="1400" height="400"><rect width="1400" height="400"/></svg>'
    )

    await expect(
      saveBannerImage({ data: svg, filename: 'banner.png', prefix: 'event-evt1' })
    ).rejects.toMatchObject({
      statusCode: 400,
      data: { messageKey: 'bannerUnsupportedFormat' },
    })
    expect(await readdir(dir)).toEqual([])
  })

  it('rejects a TIFF renamed .jpg', async () => {
    const tiff = await sharp({
      create: { width: 100, height: 100, channels: 3, background: '#000' },
    })
      .tiff()
      .toBuffer()

    await expect(
      saveBannerImage({ data: tiff, filename: 'banner.jpg', prefix: 'event-evt1' })
    ).rejects.toMatchObject({ data: { messageKey: 'bannerUnsupportedFormat' } })
  })

  it('answers 400 bannerInvalidFile for bytes that are no image', async () => {
    await expect(
      saveBannerImage({
        data: Buffer.from('definitely not an image'),
        filename: 'banner.png',
        prefix: 'event-evt1',
      })
    ).rejects.toMatchObject({ statusCode: 400, data: { messageKey: 'bannerInvalidFile' } })
  })

  it('still rejects an extension outside the list', async () => {
    await expect(
      saveBannerImage({
        data: await solidImage(10, 10),
        filename: 'banner.svg',
        prefix: 'event-evt1',
      })
    ).rejects.toMatchObject({ data: { messageKey: 'bannerUnsupportedFormat' } })
  })
})
