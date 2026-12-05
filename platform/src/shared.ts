import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest, RawReplyDefaultExpression, RawRequestDefaultExpression, RawServerDefault } from 'fastify'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import pg from 'pg'

export type App = FastifyInstance<RawServerDefault, RawRequestDefaultExpression<RawServerDefault>,
  RawReplyDefaultExpression<RawServerDefault>, FastifyBaseLogger, ZodTypeProvider>
export type Actor = { userId: string; role: 'buyer' | 'seller'; kind: 'user' | 'agent' }

export const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL ??
    `postgresql://marketplace:marketplace@127.0.0.1:${process.env.MARKETPLACE_DB_PORT ?? 55432}/marketplace`,
})

export const actors = new WeakMap<FastifyRequest, Actor>()
export const transaction = new AsyncLocalStorage<pg.PoolClient>()

export function actor(request: FastifyRequest): Actor {
  const identity = actors.get(request)
  if (!identity) fail(401, 'UNAUTHENTICATED', 'A valid credential is required.')
  return identity
}

export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const active = transaction.getStore()
  if (active) return fn(active)
  const client = await db.connect()
  let reusable = true
  try {
    await client.query('BEGIN')
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    reusable = await client.query('ROLLBACK').then(() => true, () => false)
    throw error
  } finally {
    client.release(!reusable)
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
