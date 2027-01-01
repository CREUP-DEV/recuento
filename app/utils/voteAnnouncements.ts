type Translate = (key: string, named: Record<string, unknown>, plural: number) => string

/**
 * The screen-reader announcement for a vote's status: opened, closed, or
 * closed with its winners (singular or plural by how many won) and the options
 * tied for the last place, if any.
 */
export function describeVoteStatusForScreenReader(
  open: boolean,
  winnerLabels: readonly string[],
  tiedLabels: readonly string[],
  translate: Translate,
  joinList: (items: string[]) => string
): string {
  if (open) return translate('accessibility.voteOpenedAnnouncement', {}, 1)
  const closed =
    winnerLabels.length === 0
      ? translate('accessibility.voteClosedAnnouncement', {}, 1)
      : translate(
          'accessibility.voteClosedWinnersAnnouncement',
          { winners: joinList([...winnerLabels]) },
          winnerLabels.length
        )
  if (tiedLabels.length === 0) return closed
  const tie = translate('accessibility.tieAnnouncement', { options: joinList([...tiedLabels]) }, 1)
  return `${closed}. ${tie}`
}

/**
 * What the announcement watch compares: null until the vote has loaded, so
 * the data arriving after a client navigation or a retry is not announced.
 */
export function voteAnnouncementKey(
  loaded: boolean,
  open: boolean,
  winnerLabels: readonly string[],
  tiedLabels: readonly string[] = []
): string | null {
  if (!loaded) return null
  return open ? 'open' : ['closed', ...winnerLabels, 'tied', ...tiedLabels].join('\n')
}

/** Announce only a change between two loaded states, never the first load. */
export function shouldAnnounceVoteStatus(
  previous: string | null | undefined,
  next: string | null
): boolean {
  return previous != null && next != null && previous !== next
}
