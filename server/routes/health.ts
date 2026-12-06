import {
  createError,
  defineEventHandler,
  getRequestHeader,
  setResponseHeader,
  setResponseStatus,
} from 'h3'
import { databasePool, getDatabasePoolStats } from '#db'

// Below the Docker HEALTHCHECK timeout (5 s): the pool's own connection timeout
// is much longer, so a plain query could hang past it.
const DATABASE_PROBE_TIMEOUT_MS = 3000

async function probeDatabase() {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      databasePool.query('SELECT 1'),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Database probe timed out')),
          DATABASE_PROBE_TIMEOUT_MS
        )
      }),
    ])
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export default defineEventHandler(async (event) => {
  // Only allow direct Docker/internal requests — NGINX always sets X-Forwarded-For.
  if (getRequestHeader(event, 'x-forwarded-for')) {
    throw createError({ statusCode: 404, message: 'Not found' })
  }

  // A live query decides the status. Past pool errors (an idle client dropped
  // when PostgreSQL restarted) are reported for information only: they must not
  // keep the container unhealthy once the database is back.
  const checks: Record<string, string> = {
    database: (await probeDatabase()) ? 'ok' : 'error',
  }
  const { totalCount, idleCount, waitingCount, errorCount, lastErrorAt } = getDatabasePoolStats()

  const hasError = Object.values(checks).some((v) => v === 'error')
  const status = hasError ? 'error' : 'ok'

  setResponseStatus(event, status === 'error' ? 503 : 200)
  setResponseHeader(event, 'Cache-Control', 'no-store')

  return {
    status,
    timestamp: new Date().toISOString(),
    checks,
    pool: { totalCount, idleCount, waitingCount, errorCount, lastErrorAt },
  }
})
