import { beforeEach, describe, expect, it, vi } from 'vitest'
import revoke from '~~/server/api/internal/sessions/revoke.post'
import { closeSessionsByGoogleSub } from '~~/server/utils/accountSessions'
import { writeAuditLog } from '~~/server/utils/auditLog'
import { runHandler } from '../helpers/h3'

vi.mock('~~/server/utils/accountSessions', () => ({ closeSessionsByGoogleSub: vi.fn() }))
vi.mock('~~/server/utils/auditLog', () => ({ writeAuditLog: vi.fn() }))

const TOKEN = 'service-token-service-token-service-token'
const close = vi.mocked(closeSessionsByGoogleSub)

const post = (authorization?: string, body: unknown = { google_sub: '100' }) =>
  runHandler(revoke, { method: 'POST', headers: authorization ? { authorization } : {}, body })

beforeEach(() => {
  vi.stubEnv('SESSION_REVOKE_TOKEN', TOKEN)
  close.mockReset()
  close.mockResolvedValue(['u1'])
  vi.mocked(writeAuditLog).mockReset()
})

describe('POST /api/internal/sessions/revoke', () => {
  it('closes the sessions of the account and says whether it had a user', async () => {
    const res = await post(`Bearer ${TOKEN}`)
    expect(res.status).toBe(200)
    expect(res.json).toEqual({ matched: true })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(close).toHaveBeenCalledWith('100')

    close.mockResolvedValue([])
    expect((await post(`Bearer ${TOKEN}`)).json).toEqual({ matched: false })
  })

  it.each([
    ['no header', undefined],
    ['another token', `Bearer ${TOKEN}x`],
    ['another scheme', `Basic ${TOKEN}`],
    ['the token alone', TOKEN],
    ['an empty token', 'Bearer '],
  ])('answers 401 to %s and closes nothing', async (_label, header) => {
    expect((await post(header)).status).toBe(401)
    expect(close).not.toHaveBeenCalled()
  })

  it.each([
    ['unset', undefined],
    ['blank', '  '],
    ['short', 'short-token'],
  ])('stays closed (503) while the token is %s', async (_label, value) => {
    vi.stubEnv('SESSION_REVOKE_TOKEN', value)
    expect((await post(`Bearer ${value ?? ''}`)).status).toBe(503)
    expect(close).not.toHaveBeenCalled()
  })

  it.each([[{}], [{ google_sub: 100 }], [{ google_sub: 'someone@example.com' }], [undefined]])(
    'answers 400 to the body %j',
    async (body) => {
      const res = await runHandler(revoke, {
        method: 'POST',
        headers: { authorization: `Bearer ${TOKEN}` },
        body,
      })
      expect(res.status).toBe(400)
      expect(close).not.toHaveBeenCalled()
    }
  )
})
