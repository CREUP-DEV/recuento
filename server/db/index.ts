import 'dotenv/config'
import { Pool } from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { APP_TIME_ZONE } from '~~/shared/constants/time'
import { ConfigError, requireConfigPositiveInt, requireConfigString } from '~~/shared/utils/config'
import { logError } from '#server-utils/logger'
import * as schema from './schema'

const connectionString = requireConfigString(process.env.DATABASE_URL, 'DATABASE_URL')
// Always APP_TIME_ZONE, whatever the process TZ (which only affects log
// timestamps): naive dates are validated (server/validation/events.ts), stored
// and shown in that one zone.
const databaseTimeZone = APP_TIME_ZONE

function resolveDatabaseMaxConnections() {
  const rawValue = process.env.DATABASE_MAX_CONNECTIONS

  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return 10
  }

  try {
    return requireConfigPositiveInt(rawValue, 'DATABASE_MAX_CONNECTIONS')
  } catch (error) {
    if (error instanceof ConfigError) {
      logError('db.config', error)
      return 10
    }

    throw error
  }
}

const configuredMaxConnections = resolveDatabaseMaxConnections()

interface DatabasePoolErrorSummary {
  name: string
  message: string
  code?: string | number
}

interface DatabasePoolErrorState {
  errorCount: number
  lastErrorAt: string | null
  lastError: DatabasePoolErrorSummary | null
}

interface DatabasePoolStats {
  totalCount: number
  idleCount: number
  waitingCount: number
  maxConnections: number
  errorCount: number
  lastErrorAt: string | null
  lastError: DatabasePoolErrorSummary | null
}

export const databasePool = new Pool({
  connectionString,
  options: `-c statement_timeout=30000 -c timezone=${databaseTimeZone}`,
  max: configuredMaxConnections,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 30_000,
})

const poolErrorState: DatabasePoolErrorState = {
  errorCount: 0,
  lastErrorAt: null,
  lastError: null,
}

function buildDatabasePoolErrorSummary(error: unknown): DatabasePoolErrorSummary {
  if (error instanceof Error) {
    const poolError = error as Error & { code?: unknown }
    const code =
      typeof poolError.code === 'string' || typeof poolError.code === 'number'
        ? poolError.code
        : undefined

    return {
      name: error.name,
      message: error.message.slice(0, 200),
      code,
    }
  }

  return {
    name: 'Error',
    message: String(error).slice(0, 200),
  }
}

databasePool.on('error', (error) => {
  poolErrorState.errorCount += 1
  poolErrorState.lastErrorAt = new Date().toISOString()
  poolErrorState.lastError = buildDatabasePoolErrorSummary(error)
  logError('db.pool', error)
})

export function getDatabasePoolStats(): DatabasePoolStats {
  return {
    totalCount: databasePool.totalCount,
    idleCount: databasePool.idleCount,
    waitingCount: databasePool.waitingCount,
    maxConnections: configuredMaxConnections,
    errorCount: poolErrorState.errorCount,
    lastErrorAt: poolErrorState.lastErrorAt,
    lastError: poolErrorState.lastError,
  }
}

export const db = drizzle(databasePool, { schema })
