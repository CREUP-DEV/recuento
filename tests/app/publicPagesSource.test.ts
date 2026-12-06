import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Templates and page setup run only inside Nuxt, so these checks read the
// sources for the regressions that matter: raw server messages on error
// screens, a live region on every count change, and any failed load turned
// into a 404.
const ROOT = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

describe('error screens', () => {
  it('error.vue never renders the raw statusMessage or message', () => {
    const source = read('app/error.vue')
    expect(source).not.toMatch(/error\.(statusMessage|statusText|message)\b/)
    expect(source).toMatch(/describeAppError\(/)
  })

  it('the app.vue boundary shows no raw message and no fixed 500', () => {
    const source = read('app/app.vue')
    expect(source).not.toMatch(/error\??\.message/)
    expect(source).not.toMatch(/>\s*500\s*</)
    expect(source).toMatch(/describeAppError\(/)
  })
})

describe('vote chart', () => {
  it('announces nothing per count change (one status region on the page instead)', () => {
    const source = read('app/components/VoteChart.vue')
    expect(source).not.toMatch(/aria-live/)
    expect(source).not.toMatch(/voteCount(Increased|Decreased)/)
  })

  it('passes the plural count for the minimum votes line', () => {
    expect(read('app/components/VoteChart.vue')).toMatch(
      /t\('votes\.minimumVotesInfo', \{ count: formatNumber\(minimumVotes\) \}, minimumVotes\)/
    )
  })

  it.each(['app/pages/[eventId]/[voteId]/index.vue', 'app/pages/[eventId]/[voteId]/projector.vue'])(
    '%s has a polite status region for opened, closed and winners',
    (file) => {
      expect(read(file)).toMatch(/<p class="sr-only" role="status">\{\{ announcement \}\}<\/p>/)
    }
  )
})

describe('public detail pages', () => {
  it.each(['app/pages/[eventId]/index.vue', 'app/composables/useLiveVotePage.ts'])(
    '%s throws a 404 only when the request answered 404',
    (file) => {
      const source = read(file)
      const throws = [
        ...source.matchAll(
          /if \(([^)]*\([^)]*\)[^)]*|[^)]*)\) \{\s*(?:\/\/[^\n]*\n\s*)*throw createError\(\{ status: 404/g
        ),
      ]
      expect(throws).toHaveLength(1)
      expect(throws[0]![1]).toMatch(/isNotFoundFetchError\(error\.value\)/)
    }
  )
})

describe('live vote page', () => {
  // The vote loads before the stream subscribes, so an open or close sent in
  // between is lost unless the first connection refetches too.
  it.each(['app/composables/useLiveVotePage.ts', 'app/composables/useVoteStream.ts'])(
    '%s never turns off the refetch on the first connection',
    (file) => {
      const source = read(file)
      expect(source).not.toContain('refetchOnFirstConnect')
      expect(source).not.toContain('isHydrating')
    }
  )

  // The stream is already live during a retry, so the ticket must be taken
  // before the request, not when the response lands.
  it('seeds a retried load with a ticket taken before the request', () => {
    const source = read('app/composables/useLiveVotePage.ts')
    expect(source).toMatch(
      /const ticket = stream\.beginSeed\(\)\s*\n\s*await refresh\(\)\s*\n[^\n]*stream\.seed\(vote\.value, ticket\)/
    )
    expect(source).not.toMatch(/watch\(vote,/)
  })
})

describe('projector', () => {
  const PROJECTOR = 'app/pages/[eventId]/[voteId]/projector.vue'

  // The server cannot know whether fullscreen is available: a button that
  // renders only on the client breaks hydration unless it waits for mount.
  it('shows the fullscreen button only after mount', () => {
    const source = read(PROJECTOR)
    expect(source).toMatch(/const mounted = useMounted\(\)/)
    expect(source).toMatch(/const canFullscreen = computed\(\s*\(\) => mounted\.value &&/)
    expect(source).toContain('v-if="canFullscreen"')
    expect(source).not.toContain('v-if="isFullscreenSupported"')
  })

  it('hides it when a permissions policy blocks fullscreen', () => {
    expect(read(PROJECTOR)).toContain('document.fullscreenEnabled !== false')
  })
})
