import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { API_ERROR_KEYS } from '~~/shared/constants/apiErrors'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

type Messages = Map<string, unknown>

function readLocale(locale: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, 'i18n/locales', `${locale}.json`), 'utf8'))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Flattens nested messages into `a.b.c` key paths pointing at their leaves. */
function flattenMessages(messages: unknown, prefix = '', out: Messages = new Map()): Messages {
  if (!isRecord(messages)) return out

  for (const [key, value] of Object.entries(messages)) {
    const path = prefix ? `${prefix}.${key}` : key

    if (isRecord(value)) flattenMessages(value, path, out)
    else out.set(path, value)
  }

  return out
}

function diffKeys(a: Messages, b: Messages) {
  return {
    onlyInA: [...a.keys()].filter((key) => !b.has(key)),
    onlyInB: [...b.keys()].filter((key) => !a.has(key)),
  }
}

/** Named (`{count}`) and list (`{0}`) interpolations; `{'@'}` literals are not placeholders. */
function getPlaceholders(message: unknown): string[] {
  if (typeof message !== 'string') return []

  const names = [...message.matchAll(/\{\s*([A-Za-z_$][\w$]*|\d+)\s*\}/g)].map((m) => m[1]!)
  return [...new Set(names)].sort()
}

function findPlaceholderMismatches(a: Messages, b: Messages) {
  const mismatches: string[] = []

  for (const [key, valueA] of a) {
    if (!b.has(key)) continue

    const placeholdersA = getPlaceholders(valueA).join(', ')
    const placeholdersB = getPlaceholders(b.get(key)).join(', ')

    if (placeholdersA !== placeholdersB) {
      mismatches.push(`${key}: {${placeholdersA}} vs {${placeholdersB}}`)
    }
  }

  return mismatches
}

/** Leaves that are not translatable text: empty or blank strings and non-strings. */
function findInvalidMessages(messages: Messages) {
  return [...messages]
    .filter(([, value]) => typeof value !== 'string' || value.trim() === '')
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
}

function findApiErrorKeyIssues(messages: Messages, apiErrorKeys: readonly string[]) {
  const prefix = 'apiErrors.'
  const translated = [...messages.keys()]
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length))

  return {
    missing: apiErrorKeys.filter((key) => !messages.has(`${prefix}${key}`)),
    unknown: translated.filter((key) => !apiErrorKeys.includes(key)),
  }
}

// `t(`, `$t(` and `te(` calls not preceded by an identifier character or a
// dot (so `i18n.t(` or `format(` do not count).
const CALL_PATTERN = /(?<![\w$.])(?:\$t|t|te)\(/g
// A call whose first argument is a complete string literal.
const LITERAL_CALL_PATTERN = /(?<![\w$.])(?:\$t|t|te)\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1\s*[,)]/g
const KEYPATH_PATTERN = /(?<![\w:-])keypath\s*=\s*"([^"]*)"|:keypath\s*=\s*"\s*'([^']*)'\s*"/g
const DYNAMIC_KEYPATH_PATTERN = /:keypath\s*=\s*"(?!\s*'[^']*'\s*")/g

/** Literal translation keys used in a source file, and how many dynamic keys were skipped. */
function collectTranslationKeys(source: string) {
  const keys: string[] = []
  let literalCalls = 0
  let interpolatedTemplates = 0

  for (const [, quote, key] of source.matchAll(LITERAL_CALL_PATTERN)) {
    literalCalls++

    // Template literals with interpolation are dynamic.
    if (quote === '`' && key!.includes('${')) interpolatedTemplates++
    else keys.push(key!)
  }

  for (const match of source.matchAll(KEYPATH_PATTERN)) {
    keys.push((match[1] ?? match[2])!)
  }

  const allCalls = [...source.matchAll(CALL_PATTERN)].length
  const dynamicKeypaths = [...source.matchAll(DYNAMIC_KEYPATH_PATTERN)].length

  return {
    keys,
    // Calls whose first argument is an expression, plus interpolated templates.
    skipped: allCalls - literalCalls + interpolatedTemplates + dynamicKeypaths,
  }
}

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return listSourceFiles(path)
    return /\.(?:vue|ts)$/.test(entry.name) ? [path] : []
  })
}

const es = flattenMessages(readLocale('es'))
const en = flattenMessages(readLocale('en'))

describe('i18n helpers', () => {
  // Synthetic inputs: proof that each check can report a problem.
  const base = flattenMessages({
    greeting: 'Hola {name}',
    count: '{count} voto | {count} votos',
    list: 'Elemento {0}',
    literal: "Escribe {'@'}",
    apiErrors: { notFound: 'No encontrado', forbidden: 'Prohibido' },
  })

  it('flattens nested messages into key paths', () => {
    expect([...base.keys()]).toEqual([
      'greeting',
      'count',
      'list',
      'literal',
      'apiErrors.notFound',
      'apiErrors.forbidden',
    ])
  })

  it('reports keys missing on either side', () => {
    const other = flattenMessages({ greeting: 'Hi', extra: { nested: 'x' } })

    expect(diffKeys(base, other)).toEqual({
      onlyInA: ['count', 'list', 'literal', 'apiErrors.notFound', 'apiErrors.forbidden'],
      onlyInB: ['extra.nested'],
    })
  })

  it('extracts named and list placeholders, not literals', () => {
    expect(getPlaceholders(base.get('count'))).toEqual(['count'])
    expect(getPlaceholders(base.get('list'))).toEqual(['0'])
    expect(getPlaceholders(base.get('literal'))).toEqual([])
    expect(getPlaceholders('{ b } y {a}')).toEqual(['a', 'b'])
  })

  it('reports placeholders that differ between locales', () => {
    const other = flattenMessages({
      greeting: 'Hello {nombre}',
      count: '{count} vote | {count} votes',
      list: 'Item',
      literal: "Type {'@'}",
    })

    expect(findPlaceholderMismatches(base, other)).toEqual([
      'greeting: {name} vs {nombre}',
      'list: {0} vs {}',
    ])
  })

  it('reports empty, blank and non-string messages', () => {
    const messages = flattenMessages({ a: '', b: '  ', c: 'ok', d: 3, e: ['x'], f: null })

    expect(findInvalidMessages(messages)).toEqual([
      'a: ""',
      'b: "  "',
      'd: 3',
      'e: ["x"]',
      'f: null',
    ])
  })

  it('reports API error keys without a translation and translations without a key', () => {
    expect(findApiErrorKeyIssues(base, ['notFound', 'voteNotFound'])).toEqual({
      missing: ['voteNotFound'],
      unknown: ['forbidden'],
    })
  })

  it('collects literal keys and counts dynamic ones', () => {
    const source = `
      <p>{{ $t('a.one') }} {{ t("a.two", { n }) }}</p>
      <i18n-t keypath="a.three" tag="p" />
      <i18n-t :keypath="'a.four'" />
      <i18n-t :keypath="dynamicKey" />
      const x = t(
        'a.five'
      )
      te(\`apiErrors.\${key}\`)
      t(\`a.six\`)
      t(cond ? 'a.seven' : 'a.eight')
      t(key)
      format('not.a.key'); i18n.t('ignored.member'); count('ignored')
    `

    const { keys, skipped } = collectTranslationKeys(source)

    expect(keys.sort()).toEqual(['a.five', 'a.four', 'a.one', 'a.six', 'a.three', 'a.two'])
    // The template literal, the ternary, `t(key)` and `:keypath="dynamicKey"`.
    expect(skipped).toBe(4)
  })
})

describe('locale files', () => {
  it('es.json and en.json have the same key paths', () => {
    const { onlyInA, onlyInB } = diffKeys(es, en)

    expect({ onlyInEs: onlyInA, onlyInEn: onlyInB }).toEqual({ onlyInEs: [], onlyInEn: [] })
  })

  it('use the same placeholders for each key in both locales', () => {
    expect(findPlaceholderMismatches(es, en)).toEqual([])
  })

  it('have no empty or non-string messages', () => {
    expect({ es: findInvalidMessages(es), en: findInvalidMessages(en) }).toEqual({
      es: [],
      en: [],
    })
  })

  it.each([
    ['es', es],
    ['en', en],
  ])('%s translates exactly the API error keys', (_locale, messages) => {
    expect(findApiErrorKeyIssues(messages, API_ERROR_KEYS)).toEqual({ missing: [], unknown: [] })
  })
})

describe('translation keys used in app/', () => {
  const files = listSourceFiles(join(ROOT, 'app'))
  const usages: { file: string; key: string }[] = []
  let skipped = 0

  for (const file of files) {
    const result = collectTranslationKeys(readFileSync(file, 'utf8'))
    const name = relative(ROOT, file).replaceAll('\\', '/')

    skipped += result.skipped
    usages.push(...result.keys.map((key) => ({ file: name, key })))
  }

  it('finds the literal keys (guards against a regex that matches nothing)', () => {
    console.info(
      `i18n: checked ${usages.length} literal translation keys in ${files.length} files; ` +
        `skipped ${skipped} dynamic keys (template literals, expressions)`
    )
    expect(usages.length).toBeGreaterThan(300)
  })

  it('every literal key exists in es.json as a message', () => {
    const missing = usages
      .filter(({ key }) => typeof es.get(key) !== 'string')
      .map(({ file, key }) => `${file}: ${key}`)

    expect(missing).toEqual([])
  })
})
