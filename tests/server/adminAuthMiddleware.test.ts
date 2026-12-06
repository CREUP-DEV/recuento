import { createApp, createRouter, defineEventHandler, toWebHandler, type H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError } from '~~/server/utils/apiErrors'
import { requireAuth } from '~~/server/utils/requireAuth'
import adminAuth from '~~/server/handlers/admin-auth'
import { runWithMiddleware } from '../helpers/h3'

// A factory keeps the real requireAuth (better-auth, PostgreSQL) out entirely.
vi.mock('~~/server/utils/requireAuth', () => ({ requireAuth: vi.fn() }))

const requireAuthMock = vi.mocked(requireAuth)
const SESSION = { user: { id: 'u1', email: 'admin@example.com' }, session: { id: 's1' } }

const echoRoute = defineEventHandler((event: H3Event) => ({
  route: event.path,
  adminSession: event.context.adminSession ?? null,
}))

const routes = {
  '/api/admin': echoRoute,
  '/api/admin/events': echoRoute,
  '/api/administrators': echoRoute,
  '/api/events': echoRoute,
}

function noSession() {
  requireAuthMock.mockRejectedValue(apiError(401, 'unauthorized'))
}

function withSession() {
  requireAuthMock.mockResolvedValue(SESSION as Awaited<ReturnType<typeof requireAuth>>)
}

beforeEach(() => {
  requireAuthMock.mockReset()
  noSession()
})

describe('admin-auth server middleware', () => {
  it.each([
    '/api/admin',
    '/api/admin?x=1',
    '/api/admin/events',
    '/api/admin/events?x=1',
    '/api/admin/',
  ])('answers %s without a session with the 401 JSON error', async (path) => {
    const res = await runWithMiddleware(adminAuth, routes, { path })
    expect(res.status).toBe(401)
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(res.json).toMatchObject({
      error: true,
      statusCode: 401,
      message: 'unauthorized',
      data: { messageKey: 'unauthorized' },
    })
    expect(requireAuthMock).toHaveBeenCalledTimes(1)
  })

  it('also guards admin paths that no route handles', async () => {
    const res = await runWithMiddleware(adminAuth, routes, { path: '/api/admin/unknown/deep' })
    expect(res.status).toBe(401)
    expect(requireAuthMock).toHaveBeenCalledTimes(1)
  })

  it.each(['/api/administrators', '/api/events', '/api/events?redirect=/api/admin'])(
    'leaves %s untouched',
    async (path) => {
      const res = await runWithMiddleware(adminAuth, routes, { path })
      expect(res.status).toBe(200)
      expect(res.json).toMatchObject({ adminSession: null })
      expect(requireAuthMock).not.toHaveBeenCalled()
    }
  )

  it('lets OPTIONS through without asking for a session', async () => {
    const res = await runWithMiddleware(adminAuth, routes, {
      method: 'OPTIONS',
      path: '/api/admin/events',
      headers: { origin: 'https://evil.example' },
    })
    expect(res.status).not.toBe(401)
    expect(res.status).not.toBe(403)
    expect(requireAuthMock).not.toHaveBeenCalled()
  })

  it('rejects a cross-origin POST with 403 before checking the session', async () => {
    withSession()
    const res = await runWithMiddleware(adminAuth, routes, {
      method: 'POST',
      path: '/api/admin/events',
      headers: { origin: 'https://evil.example' },
    })
    expect(res.status).toBe(403)
    expect(res.json).toMatchObject({ data: { messageKey: 'invalidRequestOrigin' } })
    expect(requireAuthMock).not.toHaveBeenCalled()
  })

  it('rejects a POST with no origin headers at all', async () => {
    withSession()
    const res = await runWithMiddleware(adminAuth, routes, {
      method: 'POST',
      path: '/api/admin/events',
    })
    expect(res.status).toBe(403)
    expect(requireAuthMock).not.toHaveBeenCalled()
  })

  it('puts the session on event.context.adminSession and keeps event.path whole', async () => {
    withSession()
    const res = await runWithMiddleware(adminAuth, routes, { path: '/api/admin/events?x=1' })
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ route: '/api/admin/events?x=1', adminSession: SESSION })
    expect(requireAuthMock).toHaveBeenCalledTimes(1)
  })

  it('lets a same-origin POST with a session reach the route', async () => {
    withSession()
    const res = await runWithMiddleware(adminAuth, routes, {
      method: 'POST',
      path: '/api/admin/events',
      headers: { origin: 'http://localhost' },
    })
    expect(res.status).toBe(200)
    expect(res.json).toMatchObject({ adminSession: SESSION })
  })

  it('passes on a 403 from requireAuth (signed in, not an admin)', async () => {
    requireAuthMock.mockRejectedValue(apiError(403, 'forbidden'))
    const res = await runWithMiddleware(adminAuth, routes, { path: '/api/admin/events' })
    expect(res.status).toBe(403)
    expect(res.json).toMatchObject({ data: { messageKey: 'forbidden' } })
  })
})

// Documents why nuxt.config.ts must register the handler without a route
// (asserted in nuxtConfig.test.ts): Nitro mounts `middleware: true` handlers
// with `h3App.use(route, handler)`, and h3 prefix-matches that literally.
describe('admin-auth mounted with a route (the production fail-open)', () => {
  async function sendThroughRoutedMount(mountRoute: string, path: string) {
    const app = createApp()
    app.use(mountRoute, adminAuth)
    const router = createRouter()
    for (const [route, handler] of Object.entries(routes)) router.use(route, handler)
    app.use(router)
    const response = await toWebHandler(app)(new Request(`http://localhost${path}`))
    return response.status
  }

  it("never runs with route '/api/admin/**', so admin routes answer without a session", async () => {
    expect(await sendThroughRoutedMount('/api/admin/**', '/api/admin/events')).toBe(200)
    expect(requireAuthMock).not.toHaveBeenCalled()
  })

  it("is skipped with route '/api/admin' too: h3 strips the prefix from event.path", async () => {
    expect(await sendThroughRoutedMount('/api/admin', '/api/admin/events')).toBe(200)
    expect(requireAuthMock).not.toHaveBeenCalled()
  })
})
