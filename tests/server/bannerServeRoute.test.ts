import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { createApp, createRouter, defineEventHandler, toWebHandler } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getBannerAbsolutePath,
  getBannerFilenameFromPublicPath,
  getBannerUploadDir,
} from '~~/server/utils/bannerPaths'
import serveBanner from '~~/server/routes/banners/[filename]'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return { ...actual, readFile: vi.fn(actual.readFile) }
})
// Serving a banner must never load sharp.
vi.mock('sharp', () => {
  throw new Error('sharp loaded by the banner route')
})

const FILENAME = 'event-asamblea-0123456789ab.webp'
const CONTENT = Buffer.from('RIFF....WEBPVP8 fake banner bytes')

const SECRET = Buffer.from('outside the banners directory')

// The banners directory sits inside its own temp root, next to a file a
// traversal would reach.
let root: string
let dir: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'recuento-banners-'))
  dir = join(root, 'banners')
  await mkdir(dir)
  vi.stubEnv('APP_BANNERS_DIR', dir)
  await writeFile(join(dir, FILENAME), CONTENT)
  await writeFile(join(root, 'secret.webp'), SECRET)
  vi.mocked(readFile).mockClear()
})

afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

async function get(filename: string, headers: Record<string, string> = {}) {
  const app = createApp()
  app.use(createRouter().get('/banners/:filename', serveBanner))
  const response = await toWebHandler(app)(
    new Request(`http://localhost/banners/${filename}`, { headers })
  )
  return { response, body: Buffer.from(await response.arrayBuffer()) }
}

/** Calls the route with an already decoded parameter, as a decoding router would. */
async function getWithParam(filename: string) {
  const app = createApp()
  app.use(
    defineEventHandler((event) => {
      event.context.params = { filename }
      return serveBanner(event)
    })
  )
  const response = await toWebHandler(app)(new Request('http://localhost/banners/x'))
  return { response, body: Buffer.from(await response.arrayBuffer()) }
}

describe('GET /banners/:filename', () => {
  it('serves the file with a long immutable cache', async () => {
    const { response, body } = await get(FILENAME)

    expect(response.status).toBe(200)
    expect(body.equals(CONTENT)).toBe(true)
    expect(response.headers.get('content-type')).toBe('image/webp')
    expect(response.headers.get('content-length')).toBe(String(CONTENT.length))
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(response.headers.get('etag')).toBeTruthy()
  })

  it('answers 404 without immutable caching when the file vanishes after the stat', async () => {
    vi.mocked(readFile).mockRejectedValueOnce(
      Object.assign(new Error('ENOENT: no such file or directory'), { code: 'ENOENT' })
    )

    const { response, body } = await get(FILENAME)

    expect(response.status).toBe(404)
    expect(JSON.parse(body.toString())).toMatchObject({ data: { messageKey: 'bannerNotFound' } })
    expect(response.headers.get('cache-control') ?? '').not.toContain('immutable')
    expect(response.headers.get('etag')).toBeNull()
  })

  it('answers 304 from the stat alone, without reading the file', async () => {
    const first = await get(FILENAME)
    const etag = first.response.headers.get('etag')!
    vi.mocked(readFile).mockClear()

    const { response, body } = await get(FILENAME, { 'if-none-match': etag })

    expect(response.status).toBe(304)
    expect(body.length).toBe(0)
    expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(readFile).not.toHaveBeenCalled()
  })

  it('answers 304 for a matching If-Modified-Since', async () => {
    const first = await get(FILENAME)
    const lastModified = first.response.headers.get('last-modified')!
    vi.mocked(readFile).mockClear()

    const { response } = await get(FILENAME, { 'if-modified-since': lastModified })

    expect(response.status).toBe(304)
    expect(readFile).not.toHaveBeenCalled()
  })

  it.each(['missing-000000000000.webp', 'banner.png'])('answers 404 for %s', async (filename) => {
    const { response } = await get(filename)
    expect(response.status).toBe(404)
    expect(readFile).not.toHaveBeenCalled()
  })

  it.each(['../secret.webp', '..\\secret.webp', 'sub/../../secret.webp'])(
    'never serves a file outside the banners directory for %s',
    async (filename) => {
      const { response, body } = await getWithParam(filename)

      expect(response.status).toBe(404)
      expect(body.includes(SECRET)).toBe(false)
    }
  )
})

describe('banner path helpers', () => {
  it.each(['../secret.webp', '..\\secret.webp', '/banners/../secret.webp'])(
    'keep %s inside the banners directory',
    (publicPath) => {
      const filename = getBannerFilenameFromPublicPath(publicPath)
      const absolutePath = getBannerAbsolutePath(filename!)

      expect(absolutePath.startsWith(getBannerUploadDir() + sep)).toBe(true)
      expect(absolutePath).not.toBe(join(root, 'secret.webp'))
    }
  )

  it.each(['..', '.', ''])('reject %j', (publicPath) => {
    expect(getBannerFilenameFromPublicPath(publicPath)).toBeNull()
  })
})
