import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

// The app ships the Tabler collection plus a local one (app/assets/icons,
// prefix `recuento`), with `fallbackToApi: false`: an icon outside them renders
// as nothing, with no error. These checks stand in for that missing error.

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const LOCAL_ICON_DIR = join(ROOT, 'app/assets/icons')

const tablerJson = JSON.parse(
  readFileSync(join(ROOT, 'node_modules/@iconify-json/tabler/icons.json'), 'utf8')
) as { icons: Record<string, unknown>; aliases?: Record<string, unknown> }
const TABLER_NAMES = new Set([
  ...Object.keys(tablerJson.icons),
  ...Object.keys(tablerJson.aliases ?? {}),
])

/** Why `icon` cannot render, or null when it can. */
function iconProblem(icon: string): string | null {
  if (icon.startsWith('i-tabler-')) {
    return TABLER_NAMES.has(icon.slice('i-tabler-'.length)) ? null : 'not in Tabler'
  }
  if (icon.startsWith('i-recuento-')) {
    const file = join(LOCAL_ICON_DIR, `${icon.slice('i-recuento-'.length)}.svg`)
    return existsSync(file) ? null : 'no SVG in app/assets/icons'
  }
  return 'collection not bundled'
}

function listFiles(dir: string, pattern: RegExp): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return listFiles(path, pattern)
    return pattern.test(entry.name) ? [path] : []
  })
}

/** Nuxt UI's default `ui.icons` map: `key: "i-lucide-…"` entries in its build. */
function nuxtUiDefaultIconKeys(): string[] {
  const sharedDir = join(ROOT, 'node_modules/@nuxt/ui/dist/shared')
  const keys = new Set<string>()
  for (const file of listFiles(sharedDir, /\.mjs$/)) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/^\s+([A-Za-z]\w*): "i-lucide-[a-z0-9-]+",?$/gm)) {
      keys.add(match[1]!)
    }
  }
  return [...keys].sort()
}

let appIcons: Record<string, string>

beforeAll(async () => {
  const url = pathToFileURL(resolve(ROOT, 'app/app.config.ts')).href
  const mod = (await import(/* @vite-ignore */ url)) as {
    default: { ui?: { icons?: Record<string, string> } }
  }
  appIcons = mod.default.ui?.icons ?? {}
})

describe('icon helpers', () => {
  it('accepts bundled icons and rejects the rest', () => {
    expect(iconProblem('i-tabler-check')).toBeNull()
    expect(iconProblem('i-tabler-no-such-icon-anywhere')).toBe('not in Tabler')
    expect(iconProblem('i-recuento-flag-es')).toBeNull()
    expect(iconProblem('i-recuento-flag-xx')).toBe('no SVG in app/assets/icons')
    expect(iconProblem('i-lucide-x')).toBe('collection not bundled')
    expect(iconProblem('i-circle-flags-es')).toBe('collection not bundled')
  })
})

describe('Nuxt UI icons (app/app.config.ts)', () => {
  const defaults = nuxtUiDefaultIconKeys()

  it('finds the Nuxt UI defaults (guards against a regex that matches nothing)', () => {
    expect(defaults.length).toBeGreaterThan(30)
    expect(defaults).toContain('close')
  })

  it('remaps every Nuxt UI default icon', () => {
    expect(defaults.filter((key) => !(key in appIcons))).toEqual([])
  })

  it('uses only bundled icons', () => {
    const problems = Object.entries(appIcons)
      .map(([key, icon]) => [key, icon, iconProblem(icon)] as const)
      .filter(([, , problem]) => problem)
      .map(([key, icon, problem]) => `${key}: ${icon} (${problem})`)

    expect(problems).toEqual([])
  })
})

describe('icons used in the source', () => {
  const files = [
    ...listFiles(join(ROOT, 'app'), /\.(?:vue|ts)$/),
    ...listFiles(join(ROOT, 'shared'), /\.ts$/),
    join(ROOT, 'nuxt.config.ts'),
  ]
  const usages: { file: string; icon: string }[] = []

  for (const file of files) {
    const source = readFileSync(file, 'utf8')
    const name = relative(ROOT, file).replaceAll('\\', '/')
    for (const match of source.matchAll(/['"`](i-[a-z0-9]+(?:-[a-z0-9]+)+)['"`]/g)) {
      usages.push({ file: name, icon: match[1]! })
    }
  }

  it('finds the icons (guards against a regex that matches nothing)', () => {
    expect(usages.length).toBeGreaterThan(50)
    expect(usages.some(({ icon }) => icon.startsWith('i-recuento-'))).toBe(true)
  })

  it('every icon exists in a bundled collection', () => {
    const problems = usages
      .map(({ file, icon }) => ({ file, icon, problem: iconProblem(icon) }))
      .filter(({ problem }) => problem)
      .map(({ file, icon, problem }) => `${file}: ${icon} (${problem})`)

    expect(problems).toEqual([])
  })
})
