import { defineEventHandler, type H3Event } from 'h3'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isAdminIdentityAuthorized, loadAdminIdentity } from '~~/server/utils/adminAccess'
import { auth } from '~~/server/utils/auth'
import { requireAuth } from '~~/server/utils/requireAuth'
import { runHandler } from '../helpers/h3'

// Factories keep better-auth and PostgreSQL out: a bare vi.mock would import
// the real modules first to automock them.
vi.mock('~~/server/utils/auth', () => ({ auth: { api: { getSession: vi.fn() } } }))
vi.mock('~~/server/utils/adminAccess', () => ({
  isAdminIdentityAuthorized: vi.fn(),
  loadAdminIdentity: vi.fn(),
}))

const getSession = vi.mocked(auth.api.getSession) as unknown as ReturnType<typeof vi.fn>
const isAuthorized = vi.mocked(isAdminIdentityAuthorized)
const loadIdentity = vi.mocked(loadAdminIdentity)
const identity = { email: 'admin@example.com', googleSub: '100' }

function sessionFor(email: string | null) {
  return { user: { id: 'u1', email }, session: { id: 's1' } }
}

// Calls requireAuth `times` times on the same event, then reports what ended
// up cached on the event.
function handlerCalling(times = 1) {
  return defineEventHandler(async (event: H3Event) => {
    let session: unknown
    for (let i = 0; i < times; i++) session = await requireAuth(event)
    return { session, cached: event.context.adminSession ?? null }
  })
}

beforeEach(() => {
  getSession.mockReset()
  isAuthorized.mockReset()
  isAuthorized.mockResolvedValue(true)
  loadIdentity.mockReset()
  loadIdentity.mockResolvedValue(identity)
})

describe('requireAuth', () => {
  it('answers 401 unauthorized without a session', async () => {
    getSession.mockResolvedValue(null)
    const res = await runHandler(handlerCalling())
    expect(res.status).toBe(401)
    expect(res.json).toMatchObject({
      message: 'unauthorized',
      data: { messageKey: 'unauthorized' },
    })
    expect(isAuthorized).not.toHaveBeenCalled()
  })

  it('asks better-auth for the session with the request headers (cookie)', async () => {
    getSession.mockResolvedValue(null)
    await runHandler(handlerCalling(), { headers: { cookie: 'better-auth.session_token=abc' } })
    expect(getSession).toHaveBeenCalledTimes(1)
    const [{ headers }] = getSession.mock.calls[0] as [{ headers: Headers }]
    expect(headers.get('cookie')).toBe('better-auth.session_token=abc')
  })

  it('skips the cookie cache, so a closed session ends at once, and never refreshes', async () => {
    getSession.mockResolvedValue(null)
    await runHandler(handlerCalling())
    expect(getSession.mock.calls[0]?.[0]).toMatchObject({
      query: { disableCookieCache: true, disableRefresh: true },
    })
  })

  it('answers 403 forbidden for a signed-in email without admin access', async () => {
    getSession.mockResolvedValue(sessionFor('someone@example.com'))
    isAuthorized.mockResolvedValue(false)
    const res = await runHandler(
      defineEventHandler(async (event: H3Event) => {
        try {
          await requireAuth(event)
        } catch (error) {
          // A refused session must never be cached for later calls.
          expect(event.context.adminSession).toBeUndefined()
          throw error
        }
      })
    )
    expect(res.status).toBe(403)
    expect(res.json).toMatchObject({ message: 'forbidden', data: { messageKey: 'forbidden' } })
  })

  it('checks the stored identity of the user, not the address in the session', async () => {
    getSession.mockResolvedValue(sessionFor('before-rename@example.com'))
    const res = await runHandler(handlerCalling())
    expect(res.status).toBe(200)
    expect(loadIdentity).toHaveBeenCalledWith('u1')
    expect(isAuthorized).toHaveBeenCalledWith(identity)
  })

  it('answers 403 when the user no longer exists, without querying access', async () => {
    getSession.mockResolvedValue(sessionFor('admin@example.com'))
    loadIdentity.mockResolvedValue(null)
    const res = await runHandler(handlerCalling())
    expect(res.status).toBe(403)
    expect(res.json).toMatchObject({ data: { messageKey: 'forbidden' } })
    expect(isAuthorized).not.toHaveBeenCalled()
  })

  it('caches an authorised session on event.context and does not fetch it again', async () => {
    const session = sessionFor('admin@example.com')
    getSession.mockResolvedValue(session)
    const res = await runHandler(handlerCalling(3))
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ session, cached: session })
    expect(getSession).toHaveBeenCalledTimes(1)
    expect(isAuthorized).toHaveBeenCalledTimes(1)
  })

  it('returns a session already on event.context without calling better-auth', async () => {
    const existing = sessionFor('admin@example.com')
    const event = { context: { adminSession: existing }, headers: new Headers() }
    await expect(requireAuth(event as unknown as H3Event)).resolves.toBe(existing)
    expect(getSession).not.toHaveBeenCalled()
  })

  it('does not swallow a failing access check', async () => {
    getSession.mockResolvedValue(sessionFor('admin@example.com'))
    isAuthorized.mockRejectedValue(new Error('db down'))
    const res = await runHandler(handlerCalling())
    expect(res.status).toBe(500)
    expect(res.json).toMatchObject({ message: 'Server Error' })
  })
})
