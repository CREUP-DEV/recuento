import { defineEventHandler } from 'h3'
import { describe, expect, it } from 'vitest'
import { assertSameOriginAdminMutationRequest } from '~~/server/utils/adminRequestProtection'
import { runHandler, type TestRequest } from '../helpers/h3'

const handler = defineEventHandler((event) => {
  assertSameOriginAdminMutationRequest(event)
  return { ok: true }
})

const UNSAFE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'] as const
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'] as const

// The test requests go to http://localhost, so with no Host header the
// request origin h3 computes is http://localhost.
const SAME_ORIGIN = 'http://localhost'

function send(request: TestRequest) {
  return runHandler(handler, { path: '/api/admin/events', ...request })
}

async function expectForbidden(request: TestRequest) {
  const res = await send(request)
  expect(res.status).toBe(403)
  expect(res.json).toMatchObject({
    statusCode: 403,
    message: 'invalidRequestOrigin',
    data: { messageKey: 'invalidRequestOrigin' },
  })
}

async function expectAllowed(request: TestRequest) {
  const res = await send(request)
  expect(res.status).toBe(200)
  if (request.method !== 'HEAD') expect(res.json).toEqual({ ok: true })
}

describe('assertSameOriginAdminMutationRequest', () => {
  describe.each(UNSAFE_METHODS)('%s', (method) => {
    it('passes with an Origin that matches the request origin', async () => {
      await expectAllowed({ method, headers: { origin: SAME_ORIGIN } })
    })

    it('is 403 with neither Origin nor Sec-Fetch-Site (curl, server to server)', async () => {
      await expectForbidden({ method })
    })

    it('is 403 with a different origin', async () => {
      await expectForbidden({ method, headers: { origin: 'https://evil.example' } })
    })

    it('is 403 when only the port or scheme differs', async () => {
      await expectForbidden({ method, headers: { origin: 'http://localhost:3000' } })
      await expectForbidden({ method, headers: { origin: 'https://localhost' } })
    })

    it('is 403 with a malformed Origin', async () => {
      await expectForbidden({ method, headers: { origin: 'not a url' } })
    })

    it("is 403 with the opaque 'null' Origin", async () => {
      await expectForbidden({ method, headers: { origin: 'null' } })
    })

    it('falls back to Sec-Fetch-Site: same-origin when Origin is absent', async () => {
      await expectAllowed({ method, headers: { 'sec-fetch-site': 'same-origin' } })
    })

    it.each(['same-site', 'cross-site', 'none'])(
      'is 403 with Sec-Fetch-Site: %s and no Origin',
      async (fetchSite) => {
        await expectForbidden({ method, headers: { 'sec-fetch-site': fetchSite } })
      }
    )
  })

  it('accepts an Origin with a trailing slash or path: only the origin is compared', async () => {
    await expectAllowed({ method: 'POST', headers: { origin: `${SAME_ORIGIN}/` } })
    await expectAllowed({ method: 'POST', headers: { origin: ` ${SAME_ORIGIN} ` } })
  })

  it('normalises the Sec-Fetch-Site value (case and whitespace)', async () => {
    await expectAllowed({ method: 'POST', headers: { 'sec-fetch-site': ' Same-Origin ' } })
  })

  it('lets a present Origin decide: a mismatch is 403 even with Sec-Fetch-Site: same-origin', async () => {
    await expectForbidden({
      method: 'POST',
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' },
    })
    await expectForbidden({
      method: 'POST',
      headers: { origin: 'null', 'sec-fetch-site': 'same-origin' },
    })
  })

  it('treats the method case-insensitively', async () => {
    await expectForbidden({ method: 'post', headers: { origin: 'https://evil.example' } })
  })

  it.each(SAFE_METHODS)('lets %s through without checking the origin', async (method) => {
    await expectAllowed({ method })
    await expectAllowed({
      method,
      headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' },
    })
  })

  describe('behind a proxy (h3 getRequestURL without options)', () => {
    // getRequestURL honours Host, honours X-Forwarded-Proto only when it is
    // exactly "https", and ignores X-Forwarded-Host. NGINX must forward Host
    // and X-Forwarded-Proto for the comparison to work.
    const proxied = { host: 'recuento.example.org', 'x-forwarded-proto': 'https' }

    it('uses Host and X-Forwarded-Proto to build the request origin', async () => {
      await expectAllowed({
        method: 'POST',
        headers: { ...proxied, origin: 'https://recuento.example.org' },
      })
    })

    it('is 403 for an https Origin when X-Forwarded-Proto is missing', async () => {
      await expectForbidden({
        method: 'POST',
        headers: { host: 'recuento.example.org', origin: 'https://recuento.example.org' },
      })
      await expectAllowed({
        method: 'POST',
        headers: { host: 'recuento.example.org', origin: 'http://recuento.example.org' },
      })
    })

    it('only honours X-Forwarded-Proto when it is exactly "https"', async () => {
      await expectForbidden({
        method: 'POST',
        headers: {
          host: 'recuento.example.org',
          'x-forwarded-proto': 'https, http',
          origin: 'https://recuento.example.org',
        },
      })
    })

    it('ignores X-Forwarded-Host: a forged one cannot make a foreign Origin match', async () => {
      await expectForbidden({
        method: 'POST',
        headers: { ...proxied, 'x-forwarded-host': 'evil.example', origin: 'https://evil.example' },
      })
      await expectAllowed({
        method: 'POST',
        headers: {
          ...proxied,
          'x-forwarded-host': 'evil.example',
          origin: 'https://recuento.example.org',
        },
      })
    })

    it('is 403 when the Host differs from the Origin host', async () => {
      await expectForbidden({
        method: 'DELETE',
        headers: { ...proxied, origin: 'https://other.example.org' },
      })
    })
  })
})
