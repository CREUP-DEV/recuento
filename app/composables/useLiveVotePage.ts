import { calculateWinners } from '~~/shared/utils/winnerCalculation'
import type { ApiResponse, PublicVoteWithEventDto } from '~~/shared/types/api'
import {
  describeVoteStatusForScreenReader,
  shouldAnnounceVoteStatus,
  voteAnnouncementKey,
} from '@/utils/voteAnnouncements'
import { isNotFoundFetchError } from '@/utils/fetchErrors'
import type { UseVoteStreamOptions } from '@/composables/useVoteStream'

// Last segment of the projector view, /<event>/<vote>/projector. Path
// segments are English across the app (/events, /admin).
export const VOTE_PROJECTOR_SEGMENT = 'projector'

/** GET /api/events/:eventId/votes/:voteId */
export type LiveVotePageData = PublicVoteWithEventDto

/**
 * Everything the public vote page and the projector show for one vote: the
 * first load (SSR or client), one live stream (useVoteStream), winners, the
 * screen-reader status announcement and confetti on close. Throws a 404 only
 * when the vote does not exist; any other failure is left to the page to show
 * with a retry. `options` go to useVoteStream (the projector turns off the
 * refetch spread).
 */
export async function useLiveVotePage(
  eventParam: string,
  voteParam: string,
  options: UseVoteStreamOptions = {}
) {
  const { t } = useI18n()
  const localePath = useLocalePath()
  const { languageTag } = useLocaleFormatting()
  const { launchConfetti } = useConfetti()

  const request = useFetch<ApiResponse<LiveVotePageData>>(
    `/api/events/${eventParam}/votes/${voteParam}`
  )
  const { data, error, status, refresh } = request
  useLastGoodData(data)

  const vote = computed(() => data.value?.data)
  const voteId = computed(() => vote.value?.id ?? voteParam)

  // Refetches on every connection, the first one included: the vote loads
  // before the stream subscribes, and an event sent in between is lost.
  const stream = useVoteStream(voteId, eventParam, options)

  // A retry after a failed first load. The stream may already be live, so the
  // ticket is taken before the request: a close pushed while it is in flight
  // must win over the response. A failed retry seeds nothing (useLastGoodData
  // may have put an older payload back).
  async function retry() {
    const ticket = stream.beginSeed()
    await refresh()
    if (!error.value && vote.value) stream.seed(vote.value, ticket)
  }

  const isOpen = computed(() => stream.open.value ?? vote.value?.open ?? false)
  const minimumVotes = computed(() => (stream.settings.value ?? vote.value)?.minimumVotes ?? null)
  const maxWinners = computed(() => (stream.settings.value ?? vote.value)?.maxWinners ?? null)

  const rawOptions = computed(() =>
    stream.options.value.length > 0 ? stream.options.value : (vote.value?.options ?? [])
  )

  const results = computed(() =>
    calculateWinners(
      rawOptions.value.map((o) => ({ id: o.id, count: o.count, canWin: o.canWin ?? true })),
      minimumVotes.value,
      maxWinners.value
    )
  )

  // Threshold marks come from the same calculation as the winners, so they
  // survive a refetch (the public GET does not send them).
  const displayOptions = computed(() =>
    rawOptions.value.map((o) => ({
      ...o,
      thresholdReached: results.value.thresholdReachedIds.has(o.id),
    }))
  )

  const winnerIds = computed(() =>
    isOpen.value || rawOptions.value.length === 0 ? [] : [...results.value.winnerIds]
  )

  const winnerOptions = computed(() =>
    displayOptions.value.filter((o) => winnerIds.value.includes(o.id))
  )

  // Level on votes for the last place: shown as a tie, never as winners.
  const tiedOptions = computed(() =>
    isOpen.value ? [] : displayOptions.value.filter((o) => results.value.tiedIds.has(o.id))
  )

  const totalVotes = computed(() => rawOptions.value.reduce((sum, o) => sum + o.count, 0))

  const details = computed(() => stream.details.value ?? vote.value ?? null)
  const voteName = computed(() => details.value?.name ?? t('votes.title'))
  const event = computed(() => details.value?.event ?? null)
  const eventPath = computed(() => `/${event.value?.slug || event.value?.id || eventParam}`)
  const votePath = computed(() => `${eventPath.value}/${details.value?.slug || voteId.value}`)
  const projectorPath = computed(() => `${votePath.value}/${VOTE_PROJECTOR_SEGMENT}`)

  // One polite announcement per status change (opened, closed, closed with
  // winners or a tie), never per count change and never on load.
  const announcement = ref('')
  watch(
    () =>
      voteAnnouncementKey(
        Boolean(vote.value),
        isOpen.value,
        winnerOptions.value.map((o) => o.label),
        tiedOptions.value.map((o) => o.label)
      ),
    (next, previous) => {
      if (!shouldAnnounceVoteStatus(previous, next)) return
      const list = new Intl.ListFormat(languageTag(), { type: 'conjunction' })
      announcement.value = describeVoteStatusForScreenReader(
        isOpen.value,
        winnerOptions.value.map((o) => o.label),
        tiedOptions.value.map((o) => o.label),
        (key, named, plural) => t(key, named, plural),
        (items) => list.format(items)
      )
    }
  )

  watch(stream.isHidden, (hidden) => {
    if (hidden) navigateTo(localePath('/'))
  })

  watch(stream.lastEvent, (last) => {
    if (
      last?.type === 'vote-closed' &&
      last.voteId === voteId.value &&
      last.confettiEnabled &&
      last.winnerIds.length > 0 &&
      // Left out by a server older than this tab.
      !last.tiedIds?.length
    ) {
      launchConfetti()
    }
  })

  await request

  if (vote.value) stream.seed(vote.value)

  if (!vote.value && isNotFoundFetchError(error.value)) {
    // Client navigation: the app.vue error boundary shows it; SSR: error.vue.
    throw createError({ status: 404, data: { messageKey: 'errors.voteNotFound' } })
  }

  return {
    vote,
    error,
    status,
    retry,
    isOpen,
    minimumVotes,
    displayOptions,
    winnerIds,
    winnerOptions,
    tiedOptions,
    totalVotes,
    voteName,
    event,
    eventPath,
    votePath,
    projectorPath,
    announcement,
    connectionState: stream.connectionState,
    reconnect: stream.reconnect,
  }
}
