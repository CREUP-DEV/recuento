import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** Every .vue and .ts file under `dir`, relative to the repository root. */
function sourceFiles(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.vue') || file.endsWith('.ts'))
    .map((file) => relative(ROOT, join(ROOT, dir, file)).replace(/\\/g, '/'))
}

// Status icons and words (winner trophies and chips, live and success marks)
// use the semantic utilities: --ui-success, --ui-warning and --ui-error are
// the 700 shades in light mode and 400 in dark (app/assets/css/main.css), so
// they keep their contrast in both. A fixed shade such as text-amber-500 is
// below 3:1 on white. Solid fills with white text (the red "live" button and
// banners) are not text shades and are left alone.
const FIXED_STATUS_TEXT =
  /(?:[\w-]+:)*text-(?:red|orange|amber|yellow|lime|green|emerald)-\d{2,3}\b/g
// Winner chips use `bg-warning/5 text-warning ring-1 ring-warning/25
// ring-inset`: a /10 fill takes the light-mode warning text just under 4.5:1.

const APP_FILES = sourceFiles('app')

describe('status colours', () => {
  it('finds the app sources', () => {
    expect(APP_FILES).toContain('app/components/VoteOptionRow.vue')
    expect(APP_FILES).toContain('app/composables/useAuth.ts')
  })

  it('recognises a fixed status shade, dark variants included', () => {
    const sample = 'class="shrink-0 text-amber-500 dark:text-yellow-300 text-green-600/80"'
    expect(sample.match(FIXED_STATUS_TEXT)).toEqual([
      'text-amber-500',
      'dark:text-yellow-300',
      'text-green-600',
    ])
    expect('text-warning text-success text-error text-white'.match(FIXED_STATUS_TEXT)).toBeNull()
  })

  it.each(APP_FILES)('%s uses text-success / text-warning / text-error', (file) => {
    expect(read(file).match(FIXED_STATUS_TEXT) ?? []).toEqual([])
  })
})
