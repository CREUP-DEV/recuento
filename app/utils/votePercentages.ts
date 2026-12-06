/**
 * Whole-number percentages that always add up to 100 (largest remainder), so
 * a projected chart never shows 33 + 33 + 33 %. All zeros when nothing was cast.
 */
export function roundVotePercentages(counts: readonly number[]): number[] {
  const total = counts.reduce((sum, count) => sum + count, 0)
  if (total === 0) return counts.map(() => 0)

  const exact = counts.map((count) => (count / total) * 100)
  const result = exact.map(Math.floor)
  const missing = 100 - result.reduce((sum, value) => sum + value, 0)

  exact
    .map((value, index) => ({ index, remainder: value - (result[index] ?? 0) }))
    .sort((a, b) => b.remainder - a.remainder)
    .slice(0, missing)
    .forEach(({ index }) => {
      result[index] = (result[index] ?? 0) + 1
    })

  return result
}

/** Open votes keep the admin's order; closed ones rank by count. */
export function orderVoteOptionsForDisplay<T extends { count: number }>(
  options: readonly T[],
  isOpen: boolean | undefined
): T[] {
  return isOpen ? [...options] : [...options].sort((a, b) => b.count - a.count)
}
