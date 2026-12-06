import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** Every .vue file under `dir`, relative to the repository root. */
function vueFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.vue'))
    .map((file) => relative(ROOT, join(ROOT, dir, file)).replace(/\\/g, '/'))
}

// During SSR, @nuxt/image's NuxtImg (and Nuxt UI's UColorModeImage, which
// renders it) added an inline onerror="this.setAttribute('data-error', 1)".
// The CSP's script-src has no 'unsafe-hashes', so the browser blocked it and
// reported a violation on every page. The app uses plain <img> instead, and
// @nuxt/image is not installed: left enabled, it would still serve a public
// sharp-backed /_ipx/** resizer that no page uses.
const APP_VUE_FILES = vueFiles('app')

describe('public images', () => {
  it('@nuxt/image is neither a dependency nor a Nuxt module', () => {
    const pkg = JSON.parse(read('package.json')) as {
      dependencies?: Record<string, string>
      devDependencies?: Record<string, string>
    }
    expect(pkg.dependencies).not.toHaveProperty('@nuxt/image')
    expect(pkg.devDependencies).not.toHaveProperty('@nuxt/image')
    expect(read('nuxt.config.ts')).not.toMatch(/['"]@nuxt\/image['"]/)
  })

  it('sharp stays a direct dependency (banner uploads use it)', () => {
    const pkg = JSON.parse(read('package.json')) as { dependencies?: Record<string, string> }
    expect(pkg.dependencies).toHaveProperty('sharp')
  })

  it('finds the app components', () => {
    expect(APP_VUE_FILES).toContain('app/components/AppLogo.vue')
  })

  it.each(APP_VUE_FILES)('%s renders no NuxtImg, NuxtPicture or UColorModeImage', (file) => {
    expect(read(file)).not.toMatch(
      /<(NuxtImg|NuxtPicture|UColorModeImage|nuxt-img|nuxt-picture|u-color-mode-image)\b/
    )
  })

  it.each(['app/components/EventCard.vue', 'app/pages/[eventId]/index.vue'])(
    '%s marks its banner decorative (the event name is right next to it)',
    (file) => {
      const img = read(file).match(/<img\b[^>]*>/)?.[0] ?? ''
      expect(img).toMatch(/\balt=""/)
      expect(img).toMatch(/\bwidth="\d+"/)
      expect(img).toMatch(/\bheight="\d+"/)
    }
  )
})
