import { unlink } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'

// Path helpers for stored banners. Kept free of sharp, so serving a banner
// never loads the image library.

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
