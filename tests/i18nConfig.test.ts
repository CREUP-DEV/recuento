import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'

// The default locale is changed in one place, LOCALE_DEFINITIONS'
// DEFAULT_LOCALE_CODE: i18n.config.ts must follow it, never repeat 'es'.
vi.mock('~~/shared/constants/locales', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~~/shared/constants/locales')>()),
  DEFAULT_LOCALE_CODE: 'en',
}))

const rootDir = fileURLToPath(new URL('../', import.meta.url))

describe('i18n.config.ts', () => {
  it('falls back to DEFAULT_LOCALE_CODE', async () => {
    // defineI18nConfig is a Nuxt auto-import; outside Nuxt it returns the
    // factory. The path is not a literal so tsc does not typecheck the file
    // (it relies on that auto-import).
    vi.stubGlobal('defineI18nConfig', (factory: unknown) => factory)
    const url = pathToFileURL(resolve(rootDir, 'i18n.config.ts')).href
    const mod = (await import(/* @vite-ignore */ url)) as {
      default: () => { fallbackLocale?: unknown }
    }
    expect(mod.default().fallbackLocale).toBe('en')
  })
})
