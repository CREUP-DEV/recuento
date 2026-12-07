import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Template-only fixes (no logic to import): these read the SFC sources and
// guard against the old markup coming back.

function source(path: string) {
  return readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8')
}

// Opening tags of `name`, honouring quoted attribute values (they may hold `>`).
function openingTags(sfc: string, name: string) {
  const tags: string[] = []
  let from = 0
  for (;;) {
    const start = sfc.indexOf(`<${name}`, from)
    if (start === -1) return tags
    const next = sfc[start + name.length + 1]
    if (next && /[\w-]/.test(next)) {
      from = start + 1
      continue
    }
    let quote: string | null = null
    let end = start
    for (; end < sfc.length; end++) {
      const char = sfc[end]
      if (quote) {
        if (char === quote) quote = null
      } else if (char === '"' || char === "'") {
        quote = char
      } else if (char === '>') {
        break
      }
    }
    tags.push(sfc.slice(start, end + 1))
    from = end + 1
  }
}

const ADMIN_VOTE_PANEL = 'app/components/admin/AdminVotePanel.vue'
const ADMIN_CONFIRM_DELETE = 'app/components/admin/AdminConfirmDeleteModal.vue'
const ADMIN_VOTE_SETTINGS_MODAL = 'app/components/admin/AdminVoteSettingsModal.vue'
const ADMIN_COUNTER_BAR = 'app/components/admin/AdminVoteCounterBar.vue'
const ADMIN_VOTE_COUNTS = 'app/composables/useAdminVoteCounts.ts'
const ADMIN_EVENTS = 'app/pages/admin/events/index.vue'
const ADMIN_EVENT = 'app/pages/admin/events/[id].vue'
const LOCAL_VOTE = 'app/pages/local.vue'

describe('modals have an accessible name (5.3)', () => {
  it.each([
    // The vote panel's modals live in these two components.
    [ADMIN_VOTE_PANEL, 0, 0],
    [ADMIN_CONFIRM_DELETE, 1, 1],
    [ADMIN_VOTE_SETTINGS_MODAL, 1, 0],
    [ADMIN_EVENTS, 1, 1],
    [ADMIN_EVENT, 1, 1],
    [LOCAL_VOTE, 3, 3],
  ])(
    '%s: every UModal has a title, every confirm dialog a description',
    (path, modals, confirms) => {
      const tags = openingTags(source(path), 'UModal')
      expect(tags).toHaveLength(modals)
      for (const tag of tags) expect(tag).toMatch(/\s:title="/)
      expect(tags.filter((tag) => /\s:description="/.test(tag))).toHaveLength(confirms)
    }
  )
})

describe('admin banners (bug-d, 5.10)', () => {
  it.each([ADMIN_EVENTS, ADMIN_EVENT])(
    '%s renders banners as plain <img> with their real size',
    (path) => {
      const sfc = source(path)
      // NuxtImg adds an inline onerror handler during SSR, which the CSP blocks.
      expect(sfc).not.toContain('<NuxtImg')
      const banners = openingTags(sfc, 'img').filter((tag) => tag.includes('ev.banner'))
      expect(banners).toHaveLength(1)
      expect(banners[0]).toContain('width="1400"')
      expect(banners[0]).toContain('height="400"')
    }
  )

  it('the list thumbnail is decorative (the event name sits next to it)', () => {
    const [banner] = openingTags(source(ADMIN_EVENTS), 'img')
    expect(banner).toMatch(/\salt=""/)
    expect(banner).toContain('loading="lazy"')
  })

  it('the event page preview describes the banner instead of repeating the name', () => {
    const images = openingTags(source(ADMIN_EVENT), 'img')
    expect(images).toHaveLength(2)
    for (const tag of images) {
      expect(tag).toContain("t('admin.bannerPreviewAlt', { name: ev.name })")
      expect(tag).not.toContain(':alt="ev.name"')
    }
  })
})

describe('admin events list', () => {
  const sfc = source(ADMIN_EVENTS)

  it('reads the vote count from votesCount (6.4)', () => {
    expect(sfc).toContain('ev.votesCount')
    expect(sfc).not.toContain('ev.votes?.length')
  })

  it('formats the date range with Intl formatRange (7.3)', () => {
    expect(sfc).toContain("formatDateRange(ev.startDate, ev.endDate, 'short')")
  })
})

describe('locale-aware formatting (7.3)', () => {
  it('access.vue has no hardcoded es-ES formatter', () => {
    const sfc = source('app/pages/admin/access.vue')
    expect(sfc).not.toContain("'es-ES'")
    expect(sfc).toContain('formatDateTimeShort')
  })

  it('AppDatePicker formats with the BCP 47 tag, not the bare locale code', () => {
    const sfc = source('app/components/AppDatePicker.vue')
    expect(sfc).not.toContain('Intl.DateTimeFormat(locale.value')
    expect(sfc).toContain('Intl.DateTimeFormat(languageTag()')
  })
})

describe('mobile counting', () => {
  it('the count input is 16 px on mobile too, so iOS does not zoom on focus (5.9)', () => {
    const [input] = openingTags(source('app/components/VoteOptionRow.vue'), 'input').filter((tag) =>
      tag.includes('v-model="countInput"')
    )
    expect(input).toContain('text-base')
    // 14 px only from the sm breakpoint up, never on a phone.
    expect(input).not.toMatch(/(^|[\s'"])text-sm/)
  })

  // At 16 px a three-digit count no longer fits the admin's w-11 input next
  // to the desktop number spinner.
  it('the admin count input drops to 14 px on desktop', () => {
    const [input] = openingTags(source('app/components/VoteOptionRow.vue'), 'input').filter((tag) =>
      tag.includes('v-model="countInput"')
    )
    expect(input).toContain("'w-11 text-base sm:text-sm'")
  })

  // Options created with the four-colour palette stored a colour that no
  // longer matches their default by index; resetting it would recolour them.
  it('hides the reset-colour button for both the current and the legacy default', () => {
    const [reset] = openingTags(source('app/components/VoteOptionRow.vue'), 'UButton').filter(
      (tag) => tag.includes("emit('updateColor', null)")
    )
    expect(reset).toContain('isDefaultOptionColorAt(option.color, index)')
    expect(reset).not.toContain('option.color !== defaultColor')
  })

  it.each([ADMIN_COUNTER_BAR, LOCAL_VOTE])(
    '%s labels counter buttons past the ninth option with initials, not ? (5.8)',
    (path) => {
      const sfc = source(path)
      expect(sfc).not.toContain("option.shortcut ?? '?'")
      expect(sfc).toContain('getOptionButtonText(option)')
    }
  )
})

describe('count requests (2.5)', () => {
  it('send no x-request-id header: the server no longer deduplicates by it', () => {
    expect(source(ADMIN_VOTE_COUNTS)).not.toContain('x-request-id')
  })
})

describe('admin vote panel pieces', () => {
  // Both are unmounted as soon as the vote leaves setup, and Vue drops an
  // emit from an unmounted component: a save that finished after the vote
  // opened would never reach the page. The panel sends their requests.
  it.each([
    'app/components/admin/AdminVoteSetupSettings.vue',
    'app/components/admin/AdminVoteAddOption.vue',
  ])('%s sends no request and declares no events', (path) => {
    const sfc = source(path)
    expect(sfc).not.toContain('$fetch')
    expect(sfc).not.toContain('defineEmits')
  })
})
