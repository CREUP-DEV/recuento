import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  checkAdminIdentity,
  holderHasAdminAccess,
  loadAdminIdentity,
  unbindAdminAccessEmail,
} from '~~/server/utils/adminAccess'
import { validateGoogleIdentity } from '~~/server/utils/googleIdentity'

// The decision alone, with better-auth's adapter and our entries stubbed. The
// real sign-in runs in googleIdentity.db.test.ts.
vi.mock('~~/server/utils/adminAccess', () => ({
  GOOGLE_PROVIDER_ID: 'google',
  checkAdminIdentity: vi.fn(),
  holderHasAdminAccess: vi.fn(),
  isEnvAdminEmail: (email: string) => email === 'reserve@example.com',
  loadAdminIdentity: vi.fn(),
  normalizeAdminEmail: (email: string) => email.trim().toLowerCase(),
  unbindAdminAccessEmail: vi.fn(),
}))
vi.mock('~~/server/utils/logger', () => ({ logWarn: vi.fn() }))

const adapter = {
  findUserByEmail: vi.fn(),
  deleteAccount: vi.fn(),
  deleteUser: vi.fn(),
  deleteUserSessions: vi.fn(),
}
const check = vi.mocked(checkAdminIdentity)

function validate(
  action: 'create-user' | 'link-account' | 'sign-in',
  over: { email?: string; emailVerified?: boolean; sub?: unknown; id?: string } = {}
) {
  const { email = 'council@example.com', emailVerified = true, sub = '100', id } = over
  return validateGoogleIdentity(
    {
      user: { id, email, emailVerified },
      source: { action, method: 'oauth', oauth: { providerId: 'google', profile: { sub } } },
    },
    { context: { internalAdapter: adapter } } as never
  )
}

const holder = (id: string, ...subs: string[]) => ({
  user: { id },
  accounts: subs.map((accountId) => ({ id: `link-${accountId}`, providerId: 'google', accountId })),
})

beforeEach(() => {
  for (const method of Object.values(adapter)) method.mockReset()
  adapter.findUserByEmail.mockResolvedValue(null)
  check.mockReset()
  check.mockResolvedValue('granted')
  vi.mocked(holderHasAdminAccess).mockReset()
  vi.mocked(holderHasAdminAccess).mockResolvedValue(true)
  vi.mocked(loadAdminIdentity).mockReset()
  vi.mocked(unbindAdminAccessEmail).mockReset()
})

describe('validateGoogleIdentity', () => {
  it.each([
    ['without a sub', { sub: null }],
    ['without an address', { email: '' }],
    ['with an unverified address', { emailVerified: false, email: 'reserve@example.com' }],
  ])('refuses a profile %s and touches nothing', async (_label, over) => {
    await expect(validate('create-user', over)).resolves.toEqual({ error: 'admin_access_required' })
    expect(adapter.findUserByEmail).not.toHaveBeenCalled()
    expect(check).not.toHaveBeenCalled()
  })

  it.each([
    ['granted', undefined],
    ['denied', { error: 'admin_access_required' }],
    ['conflict', { error: 'identity_conflict' }],
  ] as const)('answers a new account whose check is %s', async (result, expected) => {
    check.mockResolvedValue(result)
    await expect(validate('create-user')).resolves.toEqual(expected)
    expect(check).toHaveBeenCalledWith({ email: 'council@example.com', googleSub: '100' })
  })

  it('refuses to join a user of another Google account, before binding anything', async () => {
    adapter.findUserByEmail.mockResolvedValue(holder('u1', '999'))
    await expect(validate('link-account', { id: 'u1' })).resolves.toEqual({
      error: 'identity_conflict',
    })
    expect(check).not.toHaveBeenCalled()
    expect(adapter.deleteAccount).not.toHaveBeenCalled()
  })

  it('joins a user without a Google account', async () => {
    adapter.findUserByEmail.mockResolvedValue(holder('u1'))
    await expect(validate('link-account', { id: 'u1' })).resolves.toBeUndefined()
  })

  it('refuses a rename to an address of another user', async () => {
    adapter.findUserByEmail.mockResolvedValue(holder('u2', '200'))
    await expect(validate('sign-in', { id: 'u1' })).resolves.toEqual({ error: 'identity_conflict' })
    expect(adapter.deleteUser).not.toHaveBeenCalled()
  })

  it('removes a holder without access when the account signing in has its own', async () => {
    vi.mocked(holderHasAdminAccess).mockResolvedValue(false)
    adapter.findUserByEmail.mockResolvedValue(holder('u2', '200'))
    await expect(validate('sign-in', { id: 'u1' })).resolves.toBeUndefined()
    expect(holderHasAdminAccess).toHaveBeenCalledWith({
      email: 'council@example.com',
      googleSubs: ['200'],
    })
    expect(adapter.deleteUser).toHaveBeenCalledWith('u2')
  })

  it('keeps a holder without access when the account signing in has none either', async () => {
    vi.mocked(holderHasAdminAccess).mockResolvedValue(false)
    check.mockResolvedValue('denied')
    adapter.findUserByEmail.mockResolvedValue(holder('u2', '200'))
    await expect(validate('sign-in', { id: 'u1' })).resolves.toEqual({ error: 'identity_conflict' })
    expect(adapter.deleteUser).not.toHaveBeenCalled()
  })

  it('binds the entry of the stored address before checking the new one', async () => {
    const stored = { email: 'old@example.com', googleSub: '100' }
    vi.mocked(loadAdminIdentity).mockResolvedValue(stored)
    await validate('sign-in', { id: 'u1' })
    expect(check.mock.calls.map(([identity]) => identity)).toEqual([
      stored,
      { email: 'council@example.com', googleSub: '100' },
    ])
  })

  it('releases the old account of a recreated reserve admin and keeps its user', async () => {
    adapter.findUserByEmail.mockResolvedValue(holder('u1', '999'))
    const result = validate('link-account', { id: 'u1', email: 'reserve@example.com' })
    await expect(result).resolves.toBeUndefined()
    expect(adapter.deleteAccount).toHaveBeenCalledWith('link-999')
    expect(adapter.deleteUserSessions).toHaveBeenCalledWith('u1')
    expect(adapter.deleteUser).not.toHaveBeenCalled()
    expect(unbindAdminAccessEmail).toHaveBeenCalledWith('reserve@example.com')
  })

  it('removes the other user that still held a reserve address', async () => {
    adapter.findUserByEmail.mockResolvedValue(holder('u2', '999'))
    const result = validate('sign-in', { id: 'u1', email: 'reserve@example.com' })
    await expect(result).resolves.toBeUndefined()
    expect(adapter.deleteUser).toHaveBeenCalledWith('u2')
  })
})
