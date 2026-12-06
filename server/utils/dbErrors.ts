// PostgreSQL SQLSTATE for unique_violation.
const UNIQUE_VIOLATION = '23505'

interface PgErrorLike {
  code?: unknown
  constraint?: unknown
  cause?: unknown
}

// drizzle-orm wraps driver errors in a DrizzleQueryError whose `cause` is the
// pg error, so look through a few levels of `cause`.
function findPgError(error: unknown, depth = 0): PgErrorLike | null {
  if (!error || typeof error !== 'object' || depth > 4) return null
  const candidate = error as PgErrorLike
  if (candidate.code === UNIQUE_VIOLATION) return candidate
  return findPgError(candidate.cause, depth + 1)
}

/**
 * Whether `error` is a PostgreSQL unique violation, optionally on one of the
 * given constraints (index names), so a different unique index is never
 * reported as the wrong conflict.
 */
export function isUniqueViolation(error: unknown, constraints?: string | readonly string[]) {
  const pgError = findPgError(error)
  if (!pgError) return false
  if (constraints === undefined) return true
  const names = typeof constraints === 'string' ? [constraints] : constraints
  return typeof pgError.constraint === 'string' && names.includes(pgError.constraint)
}
