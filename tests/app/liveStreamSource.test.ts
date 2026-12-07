import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// One live stream per tab: every page and composable listens through the
// shared bus (app/composables/useVoteEvents.ts). These checks read the
// sources so a second EventSource, a per-page client or a filtered URL
// cannot come back unnoticed, and so the replayed `connected` stays a
// gap-guard detail the state modules never branch on.
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

function appSources(dir = join(ROOT, 'app')): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return appSources(path)
    return /\.(ts|vue)$/.test(entry.name) ? [relative(ROOT, path).split(sep).join('/')] : []
  })
}

const sources = appSources().map((path) => ({ path, source: read(path) }))
// Sorted: directory order differs between file systems.
const filesMatching = (pattern: RegExp) =>
  sources
    .filter(({ source }) => pattern.test(source))
    .map(({ path }) => path)
    .sort()

describe('shared live stream', () => {
  it('finds the app sources', () => {
    expect(sources.map(({ path }) => path)).toContain('app/composables/useVoteEvents.ts')
  })

  it('opens an EventSource only in makeSSEClient', () => {
    expect(filesMatching(/new EventSource\b/)).toEqual(['app/composables/useSSEConnection.ts'])
  })

  it('creates the SSE client only for the shared bus', () => {
    expect(filesMatching(/\bmakeSSEClient\(/)).toEqual([
      'app/composables/useSSEConnection.ts', // the definition
      'app/composables/useVoteEvents.ts',
    ])
    expect(read('app/composables/useVoteEvents.ts').match(/\bmakeSSEClient\(/g)).toHaveLength(1)
  })

  it('has no per-component useSSEConnection wrapper left', () => {
    expect(filesMatching(/\buseSSEConnection\(/)).toEqual([])
  })

  it('useVoteStream neither filters the stream by vote nor restarts it', () => {
    const source = read('app/composables/useVoteStream.ts')
    expect(source).not.toMatch(/\?voteId=/)
    expect(source).not.toMatch(/\breconnect\(\)/)
  })

  it.each(['app/utils/liveVoteState.ts', 'app/utils/activeVoteEvents.ts'])(
    '%s handles a replayed connection like a real one',
    (file) => {
      expect(read(file)).not.toMatch(/replay/i)
    }
  )

  it('the projector refetches without the spread delay', () => {
    expect(read('app/pages/[eventId]/[voteId]/projector.vue')).toMatch(/refetchSpread: false/)
  })
})
