import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// Only the parts of nuxt.config.ts these assertions read.
interface ServerHandler {
  handler: string
  middleware?: boolean
  route?: string
  method?: string
}

interface SecurityRule {
  strict?: boolean
  rateLimiter?: false | { tokensPerInterval?: unknown; interval?: unknown }
  xssValidator?: unknown
  headers?: { permissionsPolicy?: Record<string, unknown> }
}

interface RouteRule {
  security?: SecurityRule
  ssr?: boolean
  headers?: Record<string, string>
}

interface NuxtConfigShape {
  serverHandlers?: ServerHandler[]
  security?: SecurityRule
  routeRules?: Record<string, RouteRule>
  i18n?: { defaultLocale?: string; locales?: { code: string }[] }
}

// The parts of nuxt-security's build output that turn `security` into headers.
// Its package exports only the module entry, so these load by file URL.
interface NuxtSecurityInternals {
  defuReplaceArray: (config: object, defaults: object) => SecurityRule
  defaultSecurityConfig: (serverUrl: string | undefined, strict: boolean) => object
  headerStringFromObject: (optionKey: string, optionValue: unknown) => string
}

const rootDir = fileURLToPath(new URL('../../', import.meta.url))
const ADMIN_AUTH_FILE = resolve(rootDir, 'server/handlers/admin-auth.ts')

let config: NuxtConfigShape

beforeAll(async () => {
  // nuxt.config.ts calls the Nuxt auto-import defineNuxtConfig; outside Nuxt it
  // is an identity function. The config is evaluated once, here, so the global
  // can be unstubbed after the first test. The import path is not a literal so
  // tsc does not typecheck nuxt.config.ts against this project's settings.
  vi.stubGlobal('defineNuxtConfig', (value: unknown) => value)
  const configUrl = pathToFileURL(resolve(rootDir, 'nuxt.config.ts')).href
  const mod = (await import(/* @vite-ignore */ configUrl)) as { default: NuxtConfigShape }
  config = mod.default
})

async function loadNuxtSecurity(): Promise<NuxtSecurityInternals> {
  const dist = (file: string) =>
    pathToFileURL(resolve(rootDir, 'node_modules/nuxt-security/dist', file)).href
  const [merge, defaults, headers] = await Promise.all([
    import(/* @vite-ignore */ dist('utils/merge.mjs')),
    import(/* @vite-ignore */ dist('defaultConfig.mjs')),
    import(/* @vite-ignore */ dist('utils/headers.mjs')),
  ])
  return {
    defuReplaceArray: merge.defuReplaceArray,
    defaultSecurityConfig: defaults.defaultSecurityConfig,
    headerStringFromObject: headers.headerStringFromObject,
  }
}

function adminAuthHandlers(value: NuxtConfigShape) {
  return (value.serverHandlers ?? []).filter(
    (entry) => resolve(rootDir, entry.handler) === ADMIN_AUTH_FILE
  )
}

/**
 * The admin API boundary. Nitro mounts `middleware: true` handlers with
 * `h3App.use(route, handler)`, which prefix-matches literally: with
 * `route: '/api/admin/**'` the middleware never ran in production, and with
 * `route: '/api/admin'` h3 strips the prefix so the handler skips every path.
 */
function assertAdminAuthRegistration(value: NuxtConfigShape) {
  const handlers = adminAuthHandlers(value)
  expect(handlers).toHaveLength(1)
  const [handler] = handlers
  expect(handler?.middleware).toBe(true)
  expect(handler).not.toHaveProperty('route')
  expect(handler).not.toHaveProperty('method')
  expect(existsSync(ADMIN_AUTH_FILE)).toBe(true)
}

describe('nuxt.config.ts', () => {
  it('registers the admin-auth handler as middleware without a route', () => {
    assertAdminAuthRegistration(config)
  })

  it('gives no middleware handler a route', () => {
    for (const entry of config.serverHandlers ?? []) {
      if (entry.middleware) expect(entry.route, entry.handler).toBeUndefined()
    }
  })

  it('would reject the registrations that fail open', () => {
    for (const route of ['/api/admin/**', '/api/admin', '']) {
      const broken: NuxtConfigShape = {
        ...config,
        serverHandlers: (config.serverHandlers ?? []).map((entry) =>
          resolve(rootDir, entry.handler) === ADMIN_AUTH_FILE ? { ...entry, route } : entry
        ),
      }
      expect(() => assertAdminAuthRegistration(broken), `route ${route}`).toThrow()
    }
    const notMiddleware: NuxtConfigShape = {
      ...config,
      serverHandlers: (config.serverHandlers ?? []).map((entry) => ({
        ...entry,
        middleware: false,
      })),
    }
    expect(() => assertAdminAuthRegistration(notMiddleware)).toThrow()
    expect(() => assertAdminAuthRegistration({ ...config, serverHandlers: [] })).toThrow()
  })

  it.each(['/api/admin/**', '/api/sse/**'])('turns the rate limiter off for %s', (route) => {
    expect(config.routeRules?.[route]?.security?.rateLimiter).toBe(false)
  })

  it('sizes the global rate limiter with numeric values', () => {
    const limiter = config.security?.rateLimiter
    expect(limiter).toBeTypeOf('object')
    if (!limiter) throw new Error('rateLimiter must be configured')
    expect(limiter.interval).toBeTypeOf('number')
    expect(Number.isFinite(limiter.interval)).toBe(true)
    expect(limiter.interval as number).toBeGreaterThan(0)
    expect(limiter.tokensPerInterval).toBeTypeOf('number')
    expect(limiter.tokensPerInterval as number).toBeGreaterThan(0)
  })

  // nuxt-security's xssValidator JSON-stringifies every GET query and POST
  // body and answers a bare 400 (no messageKey) when the xss filter changes
  // anything, so a label such as 'A -> B' or '>50 %' could not be saved
  // (tests/server/xssValidator.test.ts). Zod validates at the boundary and Vue
  // escapes on render.
  it('turns the XSS validator off globally and in every route rule', () => {
    expect(config.security?.xssValidator).toBe(false)
    for (const [route, rule] of Object.entries(config.routeRules ?? {})) {
      expect(rule.security?.xssValidator, route).not.toBeTruthy()
    }
  })

  // nuxt-security merges `security` over its defaults with defuReplaceArray,
  // which adds every default key the config leaves out. Its non-strict
  // default denies fullscreen (fullscreen=()), which blocks
  // Element.requestFullscreen() on the projector page.
  it('sends a Permissions-Policy that allows fullscreen on this origin', async () => {
    const security = await loadNuxtSecurity()
    const merged = security.defuReplaceArray(
      { ...config.security },
      security.defaultSecurityConfig(undefined, config.security?.strict ?? false)
    )
    const header = security.headerStringFromObject(
      'permissionsPolicy',
      merged.headers?.permissionsPolicy
    )
    const directives = header.split(',').map((directive) => directive.trim())
    expect(directives).toContain('fullscreen=(self)')
    expect(directives).toContain('camera=()')
    expect(directives.filter((directive) => directive.startsWith('fullscreen='))).toHaveLength(1)
  })

  // /local keeps its state in localStorage, so a server render never matches
  // the client one. With prefix_except_default every other locale serves the
  // page under its own prefix too.
  it('renders the local counter page client-side only, in every locale', () => {
    const defaultLocale = config.i18n?.defaultLocale
    const codes = (config.i18n?.locales ?? []).map((locale) => locale.code)
    expect(defaultLocale).toBeTruthy()
    expect(codes).toContain(defaultLocale)
    expect(codes.length).toBeGreaterThan(1)

    const paths = [
      '/local',
      ...codes.filter((code) => code !== defaultLocale).map((c) => `/${c}/local`),
    ]
    for (const path of paths) {
      const rule = config.routeRules?.[path]
      expect(rule?.ssr, path).toBe(false)
      expect(rule?.headers?.['X-Robots-Tag'], path).toBe('noindex, nofollow, noarchive')
    }
  })
})
