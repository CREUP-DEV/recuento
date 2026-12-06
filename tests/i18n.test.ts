import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { API_ERROR_KEYS } from '~~/shared/constants/apiErrors'
import { DEFAULT_LOCALE_CODE, LOCALE_DEFINITIONS } from '~~/shared/constants/locales'
import { SUGGESTED_OPTION_LABEL_KEYS } from '~~/shared/constants/voteOptions'

const ROOT = fileURLToPath(new URL('../', import.meta.url))

type Messages = Map<string, unknown>

function readLocale(file: string): unknown {
  return JSON.parse(readFileSync(join(ROOT, 'i18n/locales', file), 'utf8'))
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

/**
 * How many plural forms a message has: vue-i18n splits on `|`. A literal pipe
 * would be written `{'|'}`, so interpolations are dropped before counting.
 */
function countPluralForms(message: unknown): number {
  if (typeof message !== 'string') return 0
  return message.replace(/\{[^}]*\}/g, '').split('|').length
}

function findPluralFormMismatches(a: Messages, b: Messages) {
  const mismatches: string[] = []

  for (const [key, valueA] of a) {
    if (!b.has(key)) continue

    const formsA = countPluralForms(valueA)
    const formsB = countPluralForms(b.get(key))

    if (formsA !== formsB) mismatches.push(`${key}: ${formsA} vs ${formsB}`)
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

// Comments that start a line (block and JSDoc comments, `//` lines) and HTML
// comments, so a key named only in a comment still counts as unused. Strings
// such as '/api/admin/**' never start a line, so code is left alone.
const COMMENT_PATTERN = /^\s*\/\*[\s\S]*?\*\/|^\s*\/\/.*$|<!--[\s\S]*?-->/gm
// A dotted name in quotes: `t('a.b')`, `keypath="a.b"`, `messageKey: 'errors.x'`.
const QUOTED_KEY_PATTERN = /(['"`])([A-Za-z_$][\w$]*(?:\.[\w$]+)+)\1/g
// The static start of a key built at runtime: t(`prefix.${name}`).
const DYNAMIC_PREFIX_PATTERN = /(?<![\w$.])(?:\$t|t|te)\(\s*`([^`$]*)\$\{/g

function stripComments(source: string) {
  return source.replace(COMMENT_PATTERN, '')
}

/** Every complete dotted string literal in the sources, comments excluded. */
function collectReferencedKeys(sources: readonly string[]) {
  const keys = new Set<string>()

  for (const source of sources) {
    for (const [, , key] of stripComments(source).matchAll(QUOTED_KEY_PATTERN)) keys.add(key!)
  }

  return keys
}

function collectDynamicKeyPrefixes(sources: readonly string[]) {
  const prefixes = new Set<string>()

  for (const source of sources) {
    for (const [, prefix] of stripComments(source).matchAll(DYNAMIC_PREFIX_PATTERN)) {
      prefixes.add(prefix!)
    }
  }

  return prefixes
}

function findUnusedKeys(
  messages: Messages,
  referenced: ReadonlySet<string>,
  dynamicKeys: ReadonlySet<string>
) {
  return [...messages.keys()].filter((key) => !referenced.has(key) && !dynamicKeys.has(key))
}

// Keys the code builds at runtime with t(`prefix.${name}`), by prefix. Each
// prefix lists exactly the keys it can produce (never "anything under it"), so
// a dead key that shares the prefix is still reported. A new dynamic key in the
// code fails the test below until its prefix is added here.
const DYNAMIC_KEYS: Record<string, readonly string[]> = {
  // useApiErrorMessage: `apiErrors.${messageKey}`, one per server error key.
  'apiErrors.': API_ERROR_KEYS,
  // getOptionSuggestionLabels (shared/utils/votePresentation.ts).
  'voteOptions.suggestions.': SUGGESTED_OPTION_LABEL_KEYS.flat(),
  // VoteStatus.vue: `votes.${status}`, where status is 'open' or 'closed'.
  'votes.': ['open', 'closed'],
}

const dynamicKeys = new Set(
  Object.entries(DYNAMIC_KEYS).flatMap(([prefix, names]) => names.map((name) => prefix + name))
)

// Every locale nuxt.config.ts registers, from the same list.
const locales = LOCALE_DEFINITIONS.map(
  (locale) => [locale.code, flattenMessages(readLocale(locale.file))] as const
)
const es = new Map(locales).get(DEFAULT_LOCALE_CODE)!
const otherLocales = locales.filter(([code]) => code !== DEFAULT_LOCALE_CODE)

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

  it('counts plural forms, ignoring interpolations', () => {
    expect(countPluralForms(base.get('greeting'))).toBe(1)
    expect(countPluralForms(base.get('count'))).toBe(2)
    expect(countPluralForms("Sin votos | {count} voto | {count} votos {'|'} x")).toBe(3)
    expect(countPluralForms(3)).toBe(0)
  })

  it('reports keys whose plural forms differ between locales', () => {
    const other = flattenMessages({
      greeting: 'Hello {name} | Hello all',
      count: '{count} votes',
      list: 'Item {0}',
      literal: "Type {'@'}",
    })

    expect(findPluralFormMismatches(base, other)).toEqual(['greeting: 1 vs 2', 'count: 2 vs 1'])
  })

  it('collects quoted keys and dynamic prefixes, skipping comments', () => {
    const source = `
      // t('comment.line')
      /** t('comment.block') */
      <!-- {{ t('comment.html') }} -->
      <i18n-t keypath="a.one" /> <i18n-t :keypath="'a.two'" />
      const key = cond ? 'a.three' : "a.four"
      fetch('/api/admin/**'); t('a.five') // trailing note
      t(\`votes.\${status}\`); te( \`apiErrors.\${key}\`); format(\`no.\${x}\`)
      'not a key' + 'single'
    `

    expect([...collectReferencedKeys([source])].sort()).toEqual([
      'a.five',
      'a.four',
      'a.one',
      'a.three',
      'a.two',
    ])
    expect([...collectDynamicKeyPrefixes([source])].sort()).toEqual(['apiErrors.', 'votes.'])
  })

  it('reports keys neither referenced nor built dynamically', () => {
    const messages = flattenMessages({ a: { used: 'x', dynamic: 'y', dead: 'z' } })

    expect(findUnusedKeys(messages, new Set(['a.used']), new Set(['a.dynamic']))).toEqual([
      'a.dead',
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
  it('cover the default locale and at least one other', () => {
    expect(es).toBeDefined()
    expect(otherLocales.length).toBeGreaterThan(0)
  })

  it.each(otherLocales)('es and %s have the same key paths', (_code, messages) => {
    const { onlyInA, onlyInB } = diffKeys(es, messages)

    expect({ onlyInEs: onlyInA, onlyInOther: onlyInB }).toEqual({ onlyInEs: [], onlyInOther: [] })
  })

  it.each(otherLocales)('es and %s use the same placeholders for each key', (_code, messages) => {
    expect(findPlaceholderMismatches(es, messages)).toEqual([])
  })

  it.each(otherLocales)('es and %s have the same plural forms for each key', (_code, messages) => {
    expect(findPluralFormMismatches(es, messages)).toEqual([])
  })

  it.each(locales)('%s has no empty or non-string messages', (_code, messages) => {
    expect(findInvalidMessages(messages)).toEqual([])
  })

  it.each(locales)('%s translates exactly the API error keys', (_code, messages) => {
    expect(findApiErrorKeyIssues(messages, API_ERROR_KEYS)).toEqual({ missing: [], unknown: [] })
  })

  // The language switchers translate each locale's name with `nameKey`.
  it.each(locales)('%s names every locale', (_code, messages) => {
    const missing = LOCALE_DEFINITIONS.map((locale) => locale.nameKey).filter(
      (key) => typeof messages.get(key) !== 'string'
    )

    expect(missing).toEqual([])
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

describe('unused translation keys', () => {
  const sources = ['app', 'server', 'shared'].flatMap((dir) =>
    listSourceFiles(join(ROOT, dir)).map((file) => readFileSync(file, 'utf8'))
  )

  it('every dynamic key prefix in the code is listed in DYNAMIC_KEYS', () => {
    expect([...collectDynamicKeyPrefixes(sources)].sort()).toEqual(Object.keys(DYNAMIC_KEYS).sort())
  })

  it('every key in DYNAMIC_KEYS exists in es.json as a message', () => {
    expect([...dynamicKeys].filter((key) => typeof es.get(key) !== 'string')).toEqual([])
  })

  it('every es.json key is used in app/, server/ or shared/', () => {
    const referenced = collectReferencedKeys(sources)

    // Guards against a pattern that matches nothing.
    expect(referenced.size).toBeGreaterThan(300)
    expect(findUnusedKeys(es, referenced, dynamicKeys)).toEqual([])
  })
})
