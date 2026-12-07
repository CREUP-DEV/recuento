// Runs every check a change must pass before it ships, in order, and stops at
// the first failure. deploy.sh runs it before building (DEPLOY_SKIP_VERIFY=1
// skips it). Usage: pnpm verify
import { spawnSync } from 'node:child_process'
import process from 'node:process'

/** @type {Array<[name: string, args: string[]]>} */
const steps = [
  ['Nuxt types', ['nuxt', 'prepare']],
  [
    'Lint',
    [
      'eslint',
      '.',
      '--cache',
      '--cache-strategy',
      'content',
      '--cache-location',
      'node_modules/.cache/eslint/',
    ],
  ],
  ['Format', ['oxfmt', '--check', '--threads=1']],
  ['Typecheck', ['nuxt', 'typecheck']],
  ['Typecheck scripts and tests', ['tsc', '-p', 'tsconfig.scripts.json']],
  ['Tests', ['vitest', 'run']],
]

const results = []

for (const [name, args] of steps) {
  console.log(`\n== ${name}: ${args.join(' ')} ==`)
  const started = Date.now()
  // pnpm is a .cmd shim on Windows, which only runs through a shell; Node
  // wants that as one command string. The arguments are the constants above.
  const { status, error } =
    process.platform === 'win32'
      ? spawnSync(['pnpm', 'exec', ...args].join(' '), { stdio: 'inherit', shell: true })
      : spawnSync('pnpm', ['exec', ...args], { stdio: 'inherit' })
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  const ok = status === 0 && !error
  results.push(`${ok ? 'ok  ' : 'FAIL'} ${name} (${seconds}s)`)
  if (!ok) {
    if (error) console.error(error.message)
    console.error(`\n${results.join('\n')}\n\nverify failed at: ${name}`)
    process.exit(1)
  }
}

console.log(`\n${results.join('\n')}\n\nverify passed`)
