import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Harness tests for deploy.sh. Sourcing it only defines functions (its
// `main` sits behind a BASH_SOURCE guard), so these call them directly: docker
// and ssh are bash functions, never the real commands, and nothing leaves the
// machine.

const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const DEPLOY_SH = join(ROOT, 'deploy.sh')

/** Forward slashes: Git Bash reads `C:/...` paths, not `C:\...` ones. */
const toBashPath = (path: string) => path.replace(/\\/g, '/')

/**
 * A bash that runs scripts given as native paths. On Windows a bare `bash` may
 * be WSL's, which cannot see `C:\...` paths, so Git Bash is looked up first.
 */
function findBash(): string | undefined {
  const candidates: string[] = []
  if (process.platform === 'win32') {
    const gitRoots = [
      join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Git'),
      join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Git'),
    ]
    const execPath = spawnSync('git', ['--exec-path'], { encoding: 'utf8' }).stdout?.trim()
    // <git>/mingw64/libexec/git-core
    if (execPath) gitRoots.unshift(resolve(execPath, '../../..'))
    for (const root of gitRoots) {
      candidates.push(join(root, 'bin', 'bash.exe'), join(root, 'usr', 'bin', 'bash.exe'))
    }
  } else {
    candidates.push('bash')
  }

  const probeDir = mkdtempSync(join(tmpdir(), 'recuento-bash-probe-'))
  try {
    const probe = join(probeDir, 'probe.sh')
    writeFileSync(probe, 'echo ok\n')
    for (const candidate of candidates) {
      if (candidate.includes('\\') && !existsSync(candidate)) continue
      const result = spawnSync(candidate, [toBashPath(probe)], { encoding: 'utf8' })
      if (result.status === 0 && result.stdout.trim() === 'ok') return candidate
    }
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
  return undefined
}

const BASH = findBash()

let workDir: string

beforeAll(() => {
  workDir = mkdtempSync(join(tmpdir(), 'recuento-deploy-test-'))
})

afterAll(() => {
  rmSync(workDir, { recursive: true, force: true })
})

let scriptCount = 0

/** Runs `body` in bash with deploy.sh sourced, inside `cwd`. */
function runWithDeployScript(body: string, cwd: string, env: Record<string, string> = {}) {
  const script = join(workDir, `driver-${++scriptCount}.sh`)
  writeFileSync(
    script,
    `set -euo pipefail\nsource ${JSON.stringify(toBashPath(DEPLOY_SH))}\n${body}\n`
  )
  return spawnSync(BASH!, [toBashPath(script)], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
}

describe.skipIf(!BASH)('deploy.sh check_clean_tree', () => {
  let repo: string

  const git = (...args: string[]) => {
    const result = spawnSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args],
      { cwd: repo, encoding: 'utf8' }
    )
    expect(result.status, result.stderr).toBe(0)
  }

  beforeAll(() => {
    repo = join(workDir, 'repo')
    mkdirSync(repo)
    git('init', '-q')
    writeFileSync(join(repo, 'tracked.txt'), 'tracked\n')
    git('add', 'tracked.txt')
    git('commit', '-q', '-m', 'init')
    // A user or repo setting that hides untracked files from a plain status.
    git('config', 'status.showUntrackedFiles', 'no')
  })

  it('passes a tree identical to HEAD', () => {
    const result = runWithDeployScript(
      'ALLOW_DIRTY=false\ncheck_clean_tree\necho "dirty=$DIRTY_TREE"',
      repo
    )
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('dirty=false')
  })

  it('refuses untracked files even with status.showUntrackedFiles=no', () => {
    writeFileSync(join(repo, 'untracked.txt'), 'goes into the image\n')
    try {
      const result = runWithDeployScript('ALLOW_DIRTY=false\ncheck_clean_tree', repo)
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('untracked.txt')
    } finally {
      rmSync(join(repo, 'untracked.txt'))
    }
  })
})

// `docker compose config` output as Compose prints it: services at two
// spaces, their keys at four. postgres comes first, so a parser that took the
// first container_name would read the wrong one.
const COMPOSE_CONFIG = `name: recuento
services:
  postgres:
    container_name: recuento-postgres
    image: postgres:18-alpine
  recuento-app:
    container_name: recuento-app
    environment:
      NODE_ENV: production
    image: ghcr.io/creup-dev/recuento:abc1234
volumes:
  recuento_postgres_data:
    name: recuento_recuento_postgres_data
`

const COMPOSE_CONFIG_WITHOUT_CONTAINER_NAME = COMPOSE_CONFIG.replace(
  '    container_name: recuento-app\n',
  ''
)

// docker and ssh as exported bash functions: the remote script runs in a child
// `bash -se`, as over ssh, and sees the fake docker. Every call is logged; the
// pull and the up fail on purpose, so a run that gets past the checks stops
// there (a deploy pulls first; a rollback with the image cached goes to up).
const FAKE_REMOTE = `
docker() {
  printf '%s\\n' "$*" >>"$DOCKER_LOG"
  case "$*" in
    "compose config --services") printf 'postgres\\nrecuento-app\\n' ;;
    "compose config") cat "$FAKE_COMPOSE_CONFIG" ;;
    "inspect --type container "*)
      [ -n "\${FAKE_OWNER+set}" ] || return 1
      printf '%s\\n' "$FAKE_OWNER"
      ;;
    "compose pull "* | "compose up "*) return 1 ;;
  esac
  return 0
}
export -f docker
fake_ssh() { bash -se; }
SSH_BIN=fake_ssh
VPS_HOST=test
IMAGE_NAME=ghcr.io/creup-dev/recuento
IMAGE=ghcr.io/creup-dev/recuento:abc1234
IMAGE_TAG=abc1234
APPLY_MIGRATIONS_ON_DEPLOY=true
COMPOSE_APP_SERVICE=recuento-app
COMPOSE_POSTGRES_SERVICE=postgres
COMPOSE_NGINX_SERVICE=nginx
DEPLOY_IMAGE_RETENTION=2
DEPLOY_DB_BACKUP=true
DEPLOY_DB_BACKUP_DIR=backups/recuento
DEPLOY_DB_BACKUP_RETENTION=10
REMOTE_DONE_MARKER="== Remote deploy done =="
`

describe.skipIf(!BASH)('deploy.sh remote script: app container name', () => {
  let caseCount = 0

  function runRemote(
    mode: 'deploy' | 'rollback',
    { owner, config = COMPOSE_CONFIG }: { owner?: string; config?: string }
  ) {
    const dir = join(workDir, `remote-${++caseCount}`)
    mkdirSync(dir)
    const configFile = join(dir, 'compose-config.yml')
    const logFile = join(dir, 'docker.log')
    writeFileSync(configFile, config)
    writeFileSync(logFile, '')
    const env: Record<string, string> = {
      DOCKER_LOG: toBashPath(logFile),
      FAKE_COMPOSE_CONFIG: toBashPath(configFile),
    }
    if (owner !== undefined) env.FAKE_OWNER = owner
    const result = runWithDeployScript(
      `${FAKE_REMOTE}
COMPOSE_DIR=${JSON.stringify(toBashPath(dir))}
ROLLBACK_TARGET=${mode === 'rollback' ? 'ghcr.io/creup-dev/recuento:old1234' : ''}
remote_run ${mode}`,
      dir,
      env
    )
    const calls = readFileSync(logFile, 'utf8').split('\n').filter(Boolean)
    return { ...result, calls }
  }

  const changesSomething = (call: string) =>
    /^compose (pull|run|up|exec)\b/.test(call) || /^(image rm|rm)\b/.test(call)

  it('stops before the pull when the container name belongs to the old `app` service', () => {
    const { status, stderr, calls } = runRemote('deploy', { owner: 'app' })
    expect(status).not.toBe(0)
    expect(stderr).toContain("container recuento-app belongs to Compose service 'app'")
    expect(stderr).toContain('docker rm -f recuento-app')
    expect(calls).toContain('compose config')
    expect(calls.some((call) => call.startsWith('inspect --type container'))).toBe(true)
    expect(calls.filter(changesSomething)).toEqual([])
  })

  it('stops a rollback too, before it pulls or recreates anything', () => {
    const { status, stderr, calls } = runRemote('rollback', { owner: 'app' })
    expect(status).not.toBe(0)
    expect(stderr).toContain("belongs to Compose service 'app'")
    expect(calls.filter(changesSomething)).toEqual([])
  })

  it('stops when a container with that name belongs to no Compose service', () => {
    const { status, stderr, calls } = runRemote('deploy', { owner: '' })
    expect(status).not.toBe(0)
    expect(stderr).toContain('that no Compose service owns')
    expect(calls.filter(changesSomething)).toEqual([])
  })

  it('goes on when the container belongs to the configured service', () => {
    const { calls } = runRemote('deploy', { owner: 'recuento-app' })
    expect(calls).toContain('compose pull recuento-app')
  })

  it('lets a rollback recreate the app when the container belongs to its service', () => {
    const { calls } = runRemote('rollback', { owner: 'recuento-app' })
    expect(calls).toContain('compose up -d --no-deps recuento-app')
  })

  it('goes on when no container has that name yet', () => {
    const { calls } = runRemote('deploy', {})
    expect(calls).toContain('compose pull recuento-app')
  })

  it('skips the check when the service sets no container_name', () => {
    const { calls } = runRemote('deploy', {
      owner: 'app',
      config: COMPOSE_CONFIG_WITHOUT_CONTAINER_NAME,
    })
    expect(calls.some((call) => call.startsWith('inspect --type container'))).toBe(false)
    expect(calls).toContain('compose pull recuento-app')
  })
})

describe.skipIf(!BASH)('deploy.sh check_banners_dir', () => {
  let caseCount = 0
  // The function lives in the remote script (a quoted heredoc), so sourcing
  // deploy.sh does not define it: take its source text instead.
  const checkFunction = readFileSync(DEPLOY_SH, 'utf8').match(
    /^check_banners_dir\(\) \{\n[\s\S]*?\n\}\n/m
  )?.[0]

  it('finds check_banners_dir in deploy.sh', () => {
    expect(checkFunction).toBeDefined()
  })

  // `docker compose run ... -e '<script>'` becomes `node -e '<script>'` in a
  // scratch working directory: the check runs for real, only locally.
  function runCheck(env: Record<string, string> = {}) {
    const dir = join(workDir, `banners-${++caseCount}`)
    mkdirSync(dir)
    const result = runWithDeployScript(
      `docker() {
  while [ "$#" -gt 0 ] && [ "$1" != "-e" ]; do shift; done
  node -e "$2"
}
banners_check_failed() { echo "CHECK FAILED" >&2; return 1; }
${checkFunction ?? ''}
COMPOSE_APP_SERVICE=recuento-app
check_banners_dir`,
      dir,
      { APP_BANNERS_DIR: '', ...env }
    )
    return { ...result, dir }
  }

  // The production container runs from /app/.output with the banners volume
  // mounted at the default public/banners, so an unset APP_BANNERS_DIR is not
  // by itself a lost-uploads problem.
  it('checks the default directory when APP_BANNERS_DIR is unset', () => {
    const { status, stdout, stderr, dir } = runCheck()

    expect(status).toBe(0)
    expect(stderr).not.toMatch(/APP_BANNERS_DIR is not set/)
    expect(stdout).toMatch(/public.banners is writable/)
    expect(existsSync(join(dir, 'public', 'banners'))).toBe(true)
    // A scratch directory is not a mount point (only knowable where
    // /proc/self/mountinfo exists).
    if (existsSync('/proc/self/mountinfo')) expect(stderr).toMatch(/is not a mount/)
  })

  it('checks the configured directory', () => {
    const { status, stdout } = runCheck({ APP_BANNERS_DIR: 'data/banners' })

    expect(status).toBe(0)
    expect(stdout).toMatch(/data.banners is writable/)
  })
})
