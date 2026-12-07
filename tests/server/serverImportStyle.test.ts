import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as h3 from 'h3'
import { beforeAll, describe, expect, it, vi } from 'vitest'

// Server code imports everything it uses: Nitro's auto-imports are off
// (nitro.imports.autoImport: false) so Vitest can import handlers and utils
// without a Nitro runtime. Cross-directory imports go through the aliases
// ('#db', '#db/schema', '#server-utils/<module>', '#validation/<module>',
// '~~/shared/...'); a relative import only reaches a file in the same directory.

interface RollupTransformPlugin {
  name?: string
  transform?: (code: string, id: string) => { code: string } | null
}

interface NuxtConfigShape {
  alias?: Record<string, string>
  nitro?: {
    imports?: false | { autoImport?: boolean }
    alias?: Record<string, string>
    rollupConfig?: { plugins?: RollupTransformPlugin[] }
    typescript?: { tsConfig?: { compilerOptions?: { paths?: Record<string, string[]> } } }
  }
}

const rootDir = fileURLToPath(new URL('../../', import.meta.url))
const serverDir = resolve(rootDir, 'server')
const SERVER_ALIASES = {
  '#db': resolve(rootDir, 'server/db'),
  '#server-utils': resolve(rootDir, 'server/utils'),
  '#validation': resolve(rootDir, 'server/validation'),
}

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return listSourceFiles(path)
    return /\.(?:ts|mts|js|mjs)$/.test(entry.name) ? [path] : []
  })
}

const serverFiles = listSourceFiles(serverDir).map((path) => ({
  path,
  name: relative(rootDir, path).replaceAll('\\', '/'),
  source: readFileSync(path, 'utf8'),
}))

function stripComments(source: string) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
}

/** Every module specifier: static imports, re-exports, side-effect and dynamic imports. */
function moduleSpecifiers(source: string) {
  const code = stripComments(source)
  const patterns = [
    /\bfrom\s*['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]/g,
    /^\s*import\s+['"]([^'"]+)['"]/gm,
  ]
  return patterns.flatMap((pattern) => [...code.matchAll(pattern)].map((match) => match[1]!))
}

/** Local names bound by import declarations (named, default and namespace). */
function importedNames(source: string) {
  const names = new Set<string>()
  const code = stripComments(source)
  for (const match of code.matchAll(/\bimport\s+(?:type\s+)?([^'"]*?)\s+from\s*['"]/g)) {
    const clause = match[1]!
    const braces = clause.match(/\{([^}]*)\}/)
    for (const part of braces?.[1]?.split(',') ?? []) {
      const local = part
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)
        .pop()
      if (local) names.add(local)
    }
    const outside = clause.replace(/\{[^}]*\}/, '')
    for (const token of outside.split(',')) {
      const local = token
        .trim()
        .replace(/^\*\s+as\s+/, '')
        .replace(/^type\s+/, '')
      if (/^[A-Za-z_$][\w$]*$/.test(local)) names.add(local)
    }
  }
  return names
}

function locallyDeclared(source: string, name: string) {
  return new RegExp(`\\b(?:function|const|let|var|class)\\s+${name}\\b`).test(source)
}

/** Names Nitro used to auto-import: h3 helpers, defineNitroPlugin and every server/utils export. */
function formerlyAutoImportedNames() {
  const names = new Set(Object.keys(h3).filter((name) => /^[a-z]/.test(name) && name !== 'use'))
  names.add('defineNitroPlugin')
  names.add('useRuntimeConfig')
  names.add('useNitroApp')
  for (const file of serverFiles.filter((entry) => entry.name.startsWith('server/utils/'))) {
    const exportPattern =
      /^export\s+(?:async\s+)?(?:function\s*\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm
    for (const match of file.source.matchAll(exportPattern)) names.add(match[1]!)
  }
  return names
}

describe('server import style', () => {
  it('finds the server sources', () => {
    expect(serverFiles.some((file) => file.name === 'server/handlers/admin-auth.ts')).toBe(true)
    expect(serverFiles.some((file) => file.name.startsWith('server/api/'))).toBe(true)
  })

  it('uses aliases for every import that leaves the directory', () => {
    const offenders = serverFiles.flatMap((file) =>
      moduleSpecifiers(file.source)
        .filter(
          (specifier) =>
            (specifier.startsWith('.') && !/^\.\/[^/]+$/.test(specifier)) ||
            /^(?:~~|@@)\/server\//.test(specifier) ||
            /^(?:~|@)\//.test(specifier)
        )
        .map((specifier) => `${file.name}: '${specifier}'`)
    )

    expect(offenders).toEqual([])
  })

  it('imports every h3 helper, server util and Nitro helper it calls', () => {
    const autoImported = formerlyAutoImportedNames()
    const offenders = serverFiles.flatMap((file) => {
      const code = stripComments(file.source)
      const imported = importedNames(file.source)
      return [...autoImported]
        .filter(
          (name) =>
            new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}\\s*[(<]`).test(code) &&
            !imported.has(name) &&
            !locallyDeclared(code, name)
        )
        .map((name) => `${file.name}: ${name}`)
    })

    expect(offenders).toEqual([])
  })

  it('exports no server util under the name of an h3 helper', () => {
    // server/utils still feeds the '#imports' virtual module, where a util
    // named like an h3 helper (createEvent) silently replaces it for every
    // module runtime that imports the helper from there.
    const offenders = serverFiles
      .filter((file) => file.name.startsWith('server/utils/'))
      .flatMap((file) =>
        [
          ...stripComments(file.source).matchAll(
            /\bexport\s+(?:async\s+)?(?:function\s*\*?|const|let|class)\s+([\w$]+)/g
          ),
        ]
          .map((match) => match[1]!)
          .filter((name) => name in h3)
          .map((name) => `${file.name}: ${name}`)
      )

    expect(offenders).toEqual([])
  })
})

describe('server import configuration', () => {
  let config: NuxtConfigShape
  let vitestAliases: Record<string, string>

  beforeAll(async () => {
    // Same approach as nuxtConfig.test.ts: defineNuxtConfig is an identity
    // function outside Nuxt, and the path is not a literal so tsc does not
    // typecheck nuxt.config.ts against this project's settings.
    vi.stubGlobal('defineNuxtConfig', (value: unknown) => value)
    const configUrl = pathToFileURL(resolve(rootDir, 'nuxt.config.ts')).href
    config = ((await import(/* @vite-ignore */ configUrl)) as { default: NuxtConfigShape }).default
    const vitestUrl = pathToFileURL(resolve(rootDir, 'vitest.config.ts')).href
    const vitestConfig = (
      (await import(/* @vite-ignore */ vitestUrl)) as {
        default: { resolve?: { alias?: Record<string, string> } }
      }
    ).default
    vitestAliases = vitestConfig.resolve?.alias ?? {}
  })

  it('turns off Nitro auto-imports but keeps the #imports virtual module', () => {
    const imports = config.nitro?.imports
    expect(imports).not.toBe(false)
    expect(imports && imports.autoImport).toBe(false)
  })

  it('resolves the server aliases the same way in Nitro, the app tsconfig and Vitest', () => {
    for (const [alias, target] of Object.entries(SERVER_ALIASES)) {
      expect(resolve(config.nitro?.alias?.[alias] ?? ''), `nitro.alias ${alias}`).toBe(target)
      expect(resolve(config.alias?.[alias] ?? ''), `alias ${alias}`).toBe(target)
      expect(resolve(vitestAliases[alias] ?? ''), `vitest alias ${alias}`).toBe(target)
    }
  })

  it('declares no typescript path that points at a missing file', () => {
    const paths = config.nitro?.typescript?.tsConfig?.compilerOptions?.paths ?? {}
    expect(Object.keys(paths).length).toBeGreaterThan(0)
    // Nitro writes its tsconfig into .nuxt/, so the targets are relative to it.
    const buildDir = resolve(rootDir, '.nuxt')
    const missing = Object.entries(paths).flatMap(([key, targets]) =>
      targets
        .map((target) => resolve(buildDir, target.replace(/\/\*$/, '')))
        .filter((target) => !existsSync(target))
        .map((target) => `${key} -> ${target}`)
    )

    expect(missing).toEqual([])
  })

  // Nitro bundles app/app.config.ts into the server. With auto-imports off, a
  // bare defineAppConfig call there made the built server throw a
  // ReferenceError at boot; typecheck and tests never saw it.
  it('keeps app.config.ts free of auto-imported calls', () => {
    const source = readFileSync(resolve(rootDir, 'app/app.config.ts'), 'utf8')
    expect(source).not.toMatch(/\bdefineAppConfig\s*\(/)
  })
})
