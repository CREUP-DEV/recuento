import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, resolve } from 'node:path'
import sharp from 'sharp'
import { logError } from './logger'
import { apiError } from './apiErrors'

const ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.avif'] as const

const MAX_FILE_SIZE = 5 * 1024 * 1024
// 10000px per side: prevents decompression bomb while covering legitimate large images
const MAX_RASTER_DIMENSION = 10_000
// ~80MP total pixel cap across all frames; prevents memory exhaustion
const MAX_RASTER_PIXELS = 80_000_000
// 100 frame limit for animated GIFs/WebP; prevents CPU exhaustion
const MAX_RASTER_FRAMES = 100

function validateRasterMetadata(metadata: sharp.Metadata) {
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
  slug: string
  publicPath?: string
}

const DEFAULT_BANNER_UPLOAD_DIR = 'public/banners'

export function getBannerUploadDir() {
  const configuredDir = process.env.APP_BANNERS_DIR?.trim()

  if (!configuredDir) {
    return join(process.cwd(), DEFAULT_BANNER_UPLOAD_DIR)
  }

  return isAbsolute(configuredDir) ? configuredDir : resolve(process.cwd(), configuredDir)
}

export function getBannerFilenameFromPublicPath(publicPath: string) {
  const filename = basename(publicPath)

  if (!filename || filename === '.' || filename === '..') {
    return null
  }

  return filename
}

export function getBannerAbsolutePath(filename: string) {
  return join(getBannerUploadDir(), filename)
}

export async function deleteBannerFile(publicPath: string): Promise<void> {
  const filename = getBannerFilenameFromPublicPath(publicPath)
  if (!filename) return
  try {
    await unlink(getBannerAbsolutePath(filename))
  } catch {
    // ignore — file may already be gone
  }
}

export async function saveBannerImage({
  data,
  filename,
  slug,
  publicPath = '/banners',
}: SaveBannerOptions): Promise<string> {
  if (data.length > MAX_FILE_SIZE) {
    throw apiError(400, 'bannerTooLarge')
  }

  const ext = extname(filename).toLowerCase()
  if (!ALLOWED_EXTENSIONS.includes(ext as (typeof ALLOWED_EXTENSIONS)[number])) {
    throw apiError(400, 'bannerUnsupportedFormat', {
      params: { formats: ALLOWED_EXTENSIONS.join(', ') },
    })
  }

  // Single Sharp instance — decode once for both metadata check and conversion
  const image = sharp(data, { animated: true, limitInputPixels: MAX_RASTER_PIXELS })
  const metadata = await image.metadata()
  validateRasterMetadata(metadata)

  let outputData: Buffer
  try {
    outputData = await image.rotate().webp({ quality: 82 }).toBuffer()
  } catch (error) {
    logError('banner.process', error, {
      filename,
      slug,
      inputBytes: data.length,
    })
    throw apiError(400, 'bannerInvalidFile')
  }

  const outputFilename = `${slug}.webp`
  const absoluteDir = getBannerUploadDir()

  try {
    await mkdir(absoluteDir, { recursive: true })
    await writeFile(join(absoluteDir, outputFilename), outputData)
  } catch (error) {
    logError('banner.write', error, {
      filename,
      outputFilename,
      slug,
      absoluteDir,
      absolutePath: join(absoluteDir, outputFilename),
      configuredDir: process.env.APP_BANNERS_DIR ?? null,
      cwd: process.cwd(),
      outputBytes: outputData.length,
    })
    throw apiError(500, 'bannerSaveFailed')
  }

  return `${publicPath}/${outputFilename}`
}
