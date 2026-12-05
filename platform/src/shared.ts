import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fchmodSync, mkdirSync, openSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest, RawReplyDefaultExpression, RawRequestDefaultExpression, RawServerDefault } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'

export type App = FastifyInstance<RawServerDefault, RawRequestDefaultExpression<RawServerDefault>,
  RawReplyDefaultExpression<RawServerDefault>, FastifyBaseLogger, ZodTypeProvider>
export type Actor = { userId: string; role: 'buyer' | 'seller'; kind: 'user' | 'agent' }

export type DbClient = {
  query<Row = any>(sql: string, params?: readonly any[]): { rows: Row[]; rowCount: number }
  exec(sql: string): void
}

const filename = process.env.SQLITE_PATH
  ? resolve(process.env.SQLITE_PATH)
  : fileURLToPath(new URL('../data/marketplace.sqlite', import.meta.url))
mkdirSync(dirname(filename), { recursive: true, mode: 0o700 })
const fd = openSync(filename, 'a', 0o600)
try {
  fchmodSync(fd, 0o600)
} finally {
  closeSync(fd)
}

function openDatabase() {
  const connection = new DatabaseSync(filename, { enableForeignKeyConstraints: true })
  connection.function('gen_random_uuid', () => randomUUID())
  // SQLite's built-in lower() only folds ASCII.
  connection.function('lower', { deterministic: true }, value => typeof value === 'string' ? value.toLowerCase() : null)
  return connection
}

function clientFor(connection: DatabaseSync): DbClient {
  return {
    query<Row>(sql: string, params: readonly any[] = []) {
      const statement = connection.prepare(sql)
      const bindings = Object.fromEntries(params.map((value, i) => [String(i + 1), value ?? null]))
      if (statement.columns().length) {
        const rows = statement.all(bindings) as Row[]
        return { rows, rowCount: rows.length }
      }
      return { rows: [], rowCount: Number(statement.run(bindings).changes) }
    },
    exec: sql => connection.exec(sql),
  }
}

// Standalone queries always see committed state, including while an async writer is suspended.
const committed = openDatabase()
committed.exec('PRAGMA busy_timeout = 1000; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 0')
export const db = {
  ...clientFor(committed),
  end() { if (committed.isOpen) committed.close() },
}

export const actors = new WeakMap<FastifyRequest, Actor>()
export const transaction = new AsyncLocalStorage<DbClient>()

export function isBusy(error: unknown) {
  if (!(error instanceof Error) || !('errcode' in error) || typeof error.errcode !== 'number') return false
  const primaryCode = error.errcode & 0xff
  return primaryCode === 5 || primaryCode === 6 // SQLITE_BUSY or SQLITE_LOCKED
}

export async function beginWrite() {
  const connection = openDatabase()
  const deadline = performance.now() + 5000
  for (;;) {
    try {
      connection.exec('BEGIN IMMEDIATE')
      return { client: clientFor(connection), close: () => connection.close() }
    } catch (error) {
      if (!isBusy(error) || performance.now() >= deadline) {
        connection.close()
        throw error
      }
      // A writer in this process may be waiting on the very same event loop.
      await delay(20)
    }
  }
}

export function actor(request: FastifyRequest): Actor {
  const identity = actors.get(request)
  if (!identity) fail(401, 'UNAUTHENTICATED', 'A valid credential is required.')
  return identity
}

export async function tx<T>(fn: (client: DbClient) => Promise<T> | T): Promise<T> {
  const active = transaction.getStore()
  if (active) return fn(active)
  const write = await beginWrite()
  try {
    const result = await transaction.run(write.client, fn, write.client)
    write.client.exec('COMMIT')
    return result
  } finally {
    // Closing an uncommitted SQLite connection rolls it back and invalidates escaped clients.
    write.close()
  }
}

export function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

export class ApiError extends Error {
  readonly statusCode: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.statusCode = status
    this.code = code
  }
}

export function fail(status: number, code: string, message: string): never {
  throw new ApiError(status, code, message)
}
