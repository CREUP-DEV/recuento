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
  rateLimiter?: false | { tokensPerInterval?: unknown; interval?: unknown }
}

interface NuxtConfigShape {
  serverHandlers?: ServerHandler[]
  security?: SecurityRule
  routeRules?: Record<string, { security?: SecurityRule }>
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
})
