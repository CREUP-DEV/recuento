export interface WinnerInput {
  id: string
  count: number
  canWin: boolean
}

export interface WinnerResult {
  /** Options that won outright. */
  winnerIds: Set<string>
  /** Options level on votes for the last place left: none of them has won. */
  tiedIds: Set<string>
  thresholdReachedIds: Set<string>
}

type Places = Pick<WinnerResult, 'winnerIds' | 'tiedIds'>

/**
 * Gives `places` winning places to the options with the most votes. When more
 * options than places left share the last winning count, they are tied: the
 * ones above them still win.
 */
function assignPlaces(eligible: WinnerInput[], places: number): Places {
  if (places <= 0) return { winnerIds: new Set(), tiedIds: new Set() }

  const sorted = [...eligible].sort((a, b) => b.count - a.count)
  const last = sorted[places - 1]
  const next = sorted[places]
  const tiedCount = last && next && last.count === next.count ? last.count : null

  return {
    winnerIds: new Set(
      sorted
        .slice(0, places)
        .filter((o) => o.count !== tiedCount)
        .map((o) => o.id)
    ),
    tiedIds: new Set(sorted.filter((o) => o.count === tiedCount).map((o) => o.id)),
  }
}

/**
 * Winners, ties and threshold marks of a vote. Without a minimum or a limit
 * there is one place, for the most voted option. With only a minimum, every
 * option that reaches it wins, so there is nothing to tie for.
 */
export function calculateWinners(
  options: WinnerInput[],
  minimumVotes: number | null,
  maxWinners: number | null
): WinnerResult {
  const thresholdReachedIds = new Set<string>()

  if (minimumVotes !== null) {
    for (const opt of options) {
      if (opt.canWin && opt.count >= minimumVotes) {
        thresholdReachedIds.add(opt.id)
      }
    }
  }

  if (minimumVotes !== null) {
    const pool = options.filter((o) => thresholdReachedIds.has(o.id))
    return { ...assignPlaces(pool, maxWinners ?? pool.length), thresholdReachedIds }
  }

  const eligible = options.filter((o) => o.canWin && o.count > 0)
  return { ...assignPlaces(eligible, maxWinners ?? 1), thresholdReachedIds }
}
