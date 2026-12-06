import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'

// A stand-in for the Drizzle client, for `vi.mock('~~/server/db', ...)`: every
// query builder chain is recorded, and awaiting it resolves to whatever
// `fakeDbState.respond` returns for that query (throw to make it fail).
//
//   vi.mock('~~/server/db', async () => (await import('../helpers/fakeDb')).fakeDbModule)

export type QueryRoot = 'select' | 'update' | 'insert' | 'delete' | 'execute'

export interface RecordedQuery {
  root: QueryRoot
  /** Table passed to update/insert/delete/from, or the SQL given to execute. */
  table: unknown
  /** 0 outside a transaction, else the transaction's number (1, 2, ...). */
  transaction: number
  calls: Array<{ method: string; args: unknown[] }>
}

export interface FakeDbState {
  queries: RecordedQuery[]
  respond: (query: RecordedQuery) => unknown
  /** Transactions whose callback finished without throwing. */
  committed: number[]
}

export const fakeDbState: FakeDbState = {
  queries: [],
  respond: () => [],
  committed: [],
}

export function resetFakeDb() {
  fakeDbState.queries = []
  fakeDbState.respond = () => []
  fakeDbState.committed = []
}

const CHAIN_METHODS = [
  'from',
  'innerJoin',
  'leftJoin',
  'where',
  'orderBy',
  'limit',
  'for',
  'set',
  'values',
  'returning',
  'onConflictDoNothing',
] as const

function startQuery(root: QueryRoot, transaction: number, args: unknown[]) {
  const query: RecordedQuery = {
    root,
    table: root === 'select' ? undefined : args[0],
    transaction,
    calls: [{ method: root, args }],
  }
  fakeDbState.queries.push(query)

  let result: Promise<unknown> | undefined
  const run = () => (result ??= Promise.resolve().then(() => fakeDbState.respond(query)))

  const chain: Record<string, unknown> = {
    then: (onFulfilled?: (value: unknown) => unknown, onRejected?: (error: unknown) => unknown) =>
      run().then(onFulfilled, onRejected),
    catch: (onRejected?: (error: unknown) => unknown) => run().catch(onRejected),
    finally: (onFinally?: () => void) => run().finally(onFinally),
  }
  for (const method of CHAIN_METHODS) {
    chain[method] = (...callArgs: unknown[]) => {
      query.calls.push({ method, args: callArgs })
      if (method === 'from') query.table = callArgs[0]
      return chain
    }
  }
  return chain
}

let transactionCounter = 0

type StartQuery = (...args: unknown[]) => ReturnType<typeof startQuery>

export interface FakeClient {
  select: StartQuery
  update: StartQuery
  insert: StartQuery
  delete: StartQuery
  execute: StartQuery
  transaction: <T>(callback: (tx: FakeClient) => Promise<T>) => Promise<T>
}

function createClient(transaction: number): FakeClient {
  return {
    select: (...args: unknown[]) => startQuery('select', transaction, args),
    update: (...args: unknown[]) => startQuery('update', transaction, args),
    insert: (...args: unknown[]) => startQuery('insert', transaction, args),
    delete: (...args: unknown[]) => startQuery('delete', transaction, args),
    execute: (...args: unknown[]) => startQuery('execute', transaction, args),
    transaction: async (callback) => {
      const id = ++transactionCounter
      const value = await callback(createClient(id))
      fakeDbState.committed.push(id)
      return value
    },
  }
}

export const fakeDb = createClient(0)
export const fakeDbModule = { db: fakeDb }

/** First argument of the first call to `method` in `query`. */
export function argOf(query: RecordedQuery | undefined, method: string): unknown {
  return query?.calls.find((call) => call.method === method)?.args[0]
}

const dialect = new PgDialect()

/** Renders a recorded SQL fragment (a where clause, an execute) as SQL text. */
export function renderSql(fragment: unknown) {
  return dialect.sqlToQuery(fragment as SQL)
}
