export interface VersionedOption {
  id: string
  count: number
  /** Bumped by every count change on the server; higher means newer. */
  version?: number
}

/**
 * Option versions only grow, so a snapshot (a reload or an SSE update) that
 * arrives after a newer one must not move a count back: keep the newer count
 * per option. Every other field comes from the incoming row.
 *
 * A row without a version comes from a server that does not version counts
 * (an image rolled back with this tab open): it is the truth.
 */
export function mergeOptionsByVersion<T extends VersionedOption>(
  previous: readonly T[] | undefined,
  next: readonly T[]
): T[] {
  const known = new Map((previous ?? []).map((option) => [option.id, option]))
  return next.map((option) => {
    if (typeof option.version !== 'number') return option
    const current = known.get(option.id)
    return current && typeof current.version === 'number' && current.version > option.version
      ? { ...option, count: current.count, version: current.version }
      : option
  })
}
