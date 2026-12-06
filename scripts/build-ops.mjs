// Bundles ops/migrate.mjs and ops/start.mjs, with every dependency inlined,
// into dist/ops/. The runtime image copies dist/ops to /app/ops and ships no
// node_modules at all. Usage: pnpm build:ops
import { rm } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outdir = resolve(rootDir, 'dist', 'ops')

await rm(outdir, { recursive: true, force: true })

await build({
  absWorkingDir: rootDir,
  entryPoints: ['ops/migrate.mjs', 'ops/start.mjs'],
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  // pg only loads pg-native when `pg.native` is read, which migrate.mjs never
  // does. The Nitro server stays a separate file: inlining it would break the
  // import.meta.url-relative paths of its chunks and public assets.
  external: ['pg-native', '/app/.output/*'],
  // pg and dotenv are CommonJS and call require() for Node built-ins, which an
  // ESM bundle cannot do without a real require function.
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
  // migrate.mjs resolves ../drizzle from import.meta.url, which esbuild keeps
  // as is in ESM output: /app/ops/migrate.mjs still finds /app/drizzle.
  legalComments: 'none',
  logLevel: 'info',
})
