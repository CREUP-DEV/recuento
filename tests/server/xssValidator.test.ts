import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

// Why nuxt.config.ts turns nuxt-security's xssValidator off: with the module's
// own defaults, its filter rejects ordinary vote labels. The middleware cannot
// be imported here (Node refuses its extensionless relative imports), so this
// rebuilds its check from the same `xss` package and options, and pins the
// middleware source it mirrors. If an upgrade breaks these tests, re-check the
// decision.

const securityDist = realpathSync(
  resolve(fileURLToPath(new URL('../../', import.meta.url)), 'node_modules/nuxt-security/dist')
)
const middlewareFile = resolve(securityDist, 'runtime/server/middleware/xssValidator.js')

interface XssFilter {
  process(html: string): string
}

let defaultXssRules: Record<string, unknown>
let filter: XssFilter

beforeAll(async () => {
  const { defaultSecurityConfig } = (await import(
    /* @vite-ignore */ pathToFileURL(resolve(securityDist, 'defaultConfig.mjs')).href
  )) as {
    defaultSecurityConfig: (
      siteUrl: string,
      strict: boolean
    ) => { xssValidator: Record<string, unknown> }
  }
  defaultXssRules = defaultSecurityConfig('http://localhost', false).xssValidator

  // `xss` resolved from nuxt-security's own location, as the middleware does.
  const { FilterXSS } = createRequire(middlewareFile)('xss') as {
    FilterXSS: new (options: Record<string, unknown>) => XssFilter
  }
  filter = new FilterXSS({ ...defaultXssRules, escapeHtml: undefined })
})

/** True when the middleware would answer 400: the filtered JSON differs. */
function isRejected(body: unknown) {
  const json = JSON.stringify(body)
  return filter.process(json) !== json
}

describe('nuxt-security xssValidator with its default options', () => {
  it('checks POST bodies and throws', () => {
    expect(defaultXssRules.methods).toContain('POST')
    expect(defaultXssRules.throwError).toBe(true)
  })

  it('answers a bare 400 when the filtered body differs', () => {
    const source = readFileSync(middlewareFile, 'utf8')
    expect(source).toContain('new FilterXSS(filterOpt)')
    expect(source).toMatch(/processedValue !== stringifiedValue/)
    expect(source).toMatch(/statusCode: 400,\s*statusMessage: "Bad Request"/)
  })

  it.each(['A -> B', '>50 %', 'Sí <-> No'])('rejects the legitimate option label %j', (label) => {
    expect(isRejected({ label, color: '#e64d52' })).toBe(true)
  })

  it('lets a label without angle brackets through', () => {
    expect(isRejected({ label: 'A favor', color: '#e64d52' })).toBe(false)
  })
})
