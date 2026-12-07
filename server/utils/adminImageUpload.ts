import { createHash } from 'node:crypto'
import { mkdir, open, unlink } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type sharp from 'sharp'
import type { Metadata } from 'sharp'
import { logError } from './logger'
import { apiError } from './apiErrors'
import { getBannerUploadDir } from './bannerPaths'

const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif'] as const
// What sharp reports for those files once decoded (AVIF reads as heif/av1).
const ALLOWED_FORMATS = new Set(['jpeg', 'png', 'gif', 'webp', 'heif'])

const MAX_FILE_SIZE = 5 * 1024 * 1024
// 10000px per side: prevents decompression bomb while covering legitimate large images
const MAX_RASTER_DIMENSION = 10_000
// ~80MP total pixel cap across all frames; prevents memory exhaustion
const MAX_RASTER_PIXELS = 80_000_000
// 100 frame limit for animated GIFs/WebP; prevents CPU exhaustion
const MAX_RASTER_FRAMES = 100

// Stored size: the header crops banners to this ratio anyway.
export const BANNER_WIDTH = 1400
export const BANNER_HEIGHT = 400

let sharpLoader: Promise<typeof sharp> | null = null

// sharp is loaded on the first upload only, and set up for a small server:
// no decoded-image cache and a single libvips thread per image.
function loadSharp(): Promise<typeof sharp> {
  sharpLoader ??= import('sharp')
    .then(({ default: sharpModule }) => {
      sharpModule.cache(false)
      sharpModule.concurrency(1)
      return sharpModule
    })
    .catch((error: unknown) => {
      sharpLoader = null
      throw error
    })
  return sharpLoader
}

function unsupportedFormatError() {
  return apiError(400, 'bannerUnsupportedFormat', {
    params: { formats: ALLOWED_EXTENSIONS.join(', ') },
  })
}

function validateRasterMetadata(metadata: Metadata) {
  // The extension says nothing: an SVG or TIFF renamed .png decodes too.
  if (!metadata.format || !ALLOWED_FORMATS.has(metadata.format)) {
    throw unsupportedFormatError()
  }
  if (metadata.format === 'heif' && metadata.compression !== 'av1') {
    throw unsupportedFormatError()
  }

  const width = metadata.width ?? 0
  const height = metadata.height ?? 0
  const frames = metadata.pages ?? 1

  if (width <= 0 || height <= 0) {
    throw apiError(400, 'bannerInvalidImageDimensions')
  }

  if (width > MAX_RASTER_DIMENSION || height > MAX_RASTER_DIMENSION) {
    throw apiError(400, 'bannerInvalidRasterDimensions', {
      params: { max: MAX_RASTER_DIMENSION },
    })
  }

  if (frames > MAX_RASTER_FRAMES) {
    throw apiError(400, 'bannerInvalidRasterFrames', { params: { max: MAX_RASTER_FRAMES } })
  }

  if (width * height * frames > MAX_RASTER_PIXELS) {
    throw apiError(400, 'bannerInvalidRasterPixels')
  }
}

export interface SaveBannerOptions {
  data: Buffer
  filename: string
  /** Start of the stored name, from something that never changes (`event-<id>`). */
  prefix: string
  publicPath?: string
}

export async function saveBannerImage({
  data,
  filename,
  prefix,
  publicPath = '/banners',
}: SaveBannerOptions): Promise<string> {
  if (data.length > MAX_FILE_SIZE) {
    throw apiError(400, 'bannerTooLarge')
  }

  const ext = extname(filename).toLowerCase()
  if (!ALLOWED_EXTENSIONS.includes(ext as (typeof ALLOWED_EXTENSIONS)[number])) {
    throw unsupportedFormatError()
  }

  const createImage = await loadSharp()
  // Single Sharp instance — decode once for both metadata check and conversion
  const image = createImage(data, { animated: true, limitInputPixels: MAX_RASTER_PIXELS })

  let metadata: Metadata
  try {
    metadata = await image.metadata()
  } catch {
    throw apiError(400, 'bannerInvalidFile')
  }
  validateRasterMetadata(metadata)

  let outputData: Buffer
  try {
    outputData = await image
      .rotate()
      .resize(BANNER_WIDTH, BANNER_HEIGHT, { fit: 'cover', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer()
  } catch (error) {
    logError('banner.process', error, {
      filename,
      prefix,
      inputBytes: data.length,
    })
    throw apiError(400, 'bannerInvalidFile')
  }

  // A new name for new content, so the file can be cached as immutable.
  const hash = createHash('sha256').update(outputData).digest('hex').slice(0, 12)
  const outputFilename = `${prefix}-${hash}.webp`
  const absoluteDir = getBannerUploadDir()
  const absolutePath = join(absoluteDir, outputFilename)

  try {
    await mkdir(absoluteDir, { recursive: true })
    await writeNewFile(absolutePath, outputData)
  } catch (error) {
    if (isAlreadyExists(error)) return `${publicPath}/${outputFilename}`

    logError('banner.write', error, {
      filename,
      outputFilename,
      prefix,
      absoluteDir,
      absolutePath,
      configuredDir: process.env.APP_BANNERS_DIR ?? null,
      cwd: process.cwd(),
      outputBytes: outputData.length,
    })
    throw apiError(500, 'bannerSaveFailed')
  }

  return `${publicPath}/${outputFilename}`
}

/**
 * Creates the file, failing with EEXIST if it exists: an existing name already
 * holds this content, and clients may be loading it under an immutable cache,
 * so it is never rewritten. A failed write removes the partial file it created.
 */
async function writeNewFile(absolutePath: string, data: Buffer) {
  const handle = await open(absolutePath, 'wx')
  try {
    await handle.writeFile(data)
  } catch (error) {
    await handle.close().catch(() => undefined)
    await unlink(absolutePath).catch(() => undefined)
    throw error
  }
  await handle.close()
}

function isAlreadyExists(error: unknown) {
  return (error as NodeJS.ErrnoException | null)?.code === 'EEXIST'
}
