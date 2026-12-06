/**
 * Orders writes to a vote's non-versioned fields (open state, minimum votes,
 * max winners, confetti, name) between SSE pushes and refetches. Counts carry
 * a version and merge by it; these fields don't, so a refetch response must
 * not overwrite a value that a push, or a refetch sent later, already wrote.
 *
 * Each field group is tracked on its own: a stream of count updates must not
 * stop a reconnect refetch from restoring the open state, which those updates
 * do not carry.
 */
export function createVoteRefetchGuard<Field extends string>() {
  let clock = 0
  const lastWrite = new Map<Field, number>()

  return {
    /** A push wrote these fields: refetches sent before it must not overwrite them. */
    markPushed(...fields: Field[]) {
      const seq = ++clock
      for (const field of fields) lastWrite.set(field, seq)
    },
    /** Call right before sending a refetch; pass the ticket to accept(). */
    startRefetch(): number {
      return ++clock
    },
    /** Whether the response to `ticket` may write `field`; claims the field if so. */
    accept(ticket: number, field: Field): boolean {
      if ((lastWrite.get(field) ?? 0) > ticket) return false
      lastWrite.set(field, ticket)
      return true
    },
  }
}
