import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import {
  defineEventHandler,
  getRequestHeader,
  getRouterParam,
  setResponseHeader,
  setResponseStatus,
  type H3Event,
} from 'h3'
import { getBannerAbsolutePath, getBannerFilenameFromPublicPath } from '#server-utils/bannerPaths'
import { apiError } from '#server-utils/apiErrors'

const ALLOWED_BANNER_EXTENSIONS = new Set(['.webp'])

// Every upload gets a new content-hashed name, so a stored file never changes.
const BANNER_CACHE_CONTROL = 'public, max-age=31536000, immutable'

export default defineEventHandler(async (event) => {
  const filenameParam = getRouterParam(event, 'filename')

  if (!filenameParam) {
    throw apiError(404, 'bannerNotFound')
  }

  const filename = getBannerFilenameFromPublicPath(filenameParam)
  const extension = filename ? extname(filename).toLowerCase() : ''

  if (!filename || !ALLOWED_BANNER_EXTENSIONS.has(extension)) {
    throw apiError(404, 'bannerNotFound')
  }

  const absolutePath = getBannerAbsolutePath(filename)
  const fileStat = await stat(absolutePath).catch(() => null)
  if (!fileStat?.isFile()) {
    throw apiError(404, 'bannerNotFound')
  }

  const lastModified = fileStat.mtime.toUTCString()
  const etag = `"${fileStat.size}-${fileStat.mtimeMs}"`

  // Answered from the stat alone: the file is never opened.
  if (
    getRequestHeader(event, 'if-none-match') === etag ||
    getRequestHeader(event, 'if-modified-since') === lastModified
  ) {
    setCacheHeaders(event, lastModified, etag)
    setResponseStatus(event, 304)
    return null
  }

  // Read whole (banners are about 100 KB): unlike a stream, nothing stays open
  // when the client aborts. The file can vanish after the stat (a replaced
  // banner being removed): that is a 404, and the error never carries the
  // immutable cache headers.
  let content: Buffer
  try {
    content = await readFile(absolutePath)
  } catch {
    throw apiError(404, 'bannerNotFound')
  }

  setCacheHeaders(event, lastModified, etag)
  setResponseHeader(event, 'Content-Type', 'image/webp')
  setResponseHeader(event, 'Content-Length', content.length)

  return content
})

function setCacheHeaders(event: H3Event, lastModified: string, etag: string) {
  setResponseHeader(event, 'Cache-Control', BANNER_CACHE_CONTROL)
  setResponseHeader(event, 'Last-Modified', lastModified)
  setResponseHeader(event, 'ETag', etag)
}
