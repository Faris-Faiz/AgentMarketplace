import { registerComparison } from './comparison.ts'
import { registerVoiceReview, type VoiceReviewConfig } from './voice-review.ts'
import { startBuyerDispatch, type BuyerDispatch } from './dispatch.ts'
import Fastify, { LogController } from 'fastify'
import type { FastifyError, FastifyRequest } from 'fastify'
import swagger from '@fastify/swagger'
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod'
import type { ZodTypeProvider } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { authenticate } from './auth.ts'
import { registerChats } from './chats.ts'
import { registerCatalog } from './catalog.ts'
import { registerMeetups } from './meetups.ts'
import { registerPayments } from './payments.ts'
import { actor, ApiError, beginWrite, db, fail, hash, isBusy, transaction } from './shared.ts'
import { registerTransactions } from './transactions.ts'
import { registerVoice } from './voice.ts'

const mutationMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])
const idempotencyKey = z.string().regex(/^[!-~]{1,128}$/)
const mutationHeaders = z.looseObject({ 'idempotency-key': idempotencyKey })
const openApiSecurity: Record<string, string[]>[] = [{ sessionCookie: [] }, { sessionHeader: [] }, { agentBearer: [] }]

type StoredResponse = { fingerprint: string; status: number; content_type: string | null; body: string | null }

export async function buildApp({ logger = false, buyerDispatch, voiceReview }: { logger?: boolean; buyerDispatch?: BuyerDispatch; voiceReview?: VoiceReviewConfig } = {}) {
  const app = Fastify({ logger, logController: new LogController({ disableRequestLogging: true }) })
    .withTypeProvider<ZodTypeProvider>()
  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  await app.register(swagger, {
    openapi: {
      openapi: '3.1.0',
      info: { title: 'Marketplace Platform', version: '0.1.0' },
      components: {
        securitySchemes: {
          sessionCookie: { type: 'apiKey', in: 'cookie', name: 'marketplace_session' },
          sessionHeader: { type: 'apiKey', in: 'header', name: 'Authorization', description: 'Session <token>' },
          agentBearer: { type: 'http', scheme: 'bearer' },
        },
      },
    },
    transform: jsonSchemaTransform,
  })

  app.addHook('onRequest', authenticate)
  app.setErrorHandler((cause, request, reply) => {
    const error = (cause instanceof Error ? cause : new Error('Unexpected request failure')) as FastifyError
    if (isBusy(error)) {
      return reply.header('Retry-After', '1').code(503).send({
        code: 'DATABASE_BUSY', message: 'Database is busy. Retry the request.', requestId: request.id,
      })
    }
    if (error instanceof ApiError) {
      return reply.code(error.statusCode).send({ code: error.code, message: error.message, requestId: request.id })
    }
    if (error.validation) {
      return reply.code(400).send({
        code: 'VALIDATION_ERROR',
        message: 'Request validation failed.',
        requestId: request.id,
        fieldErrors: error.validation.map(issue => ({ path: issue.instancePath, message: issue.message })),
      })
    }
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ code: error.code, message: error.message, requestId: request.id })
    }
    request.log.error({ code: error.code, requestId: request.id }, 'Request failed')
    return reply.code(500).send({ code: 'INTERNAL_ERROR', message: 'Request failed.', requestId: request.id })
  })
  app.setNotFoundHandler((request, reply) => {
    return reply.code(404).send({ code: 'NOT_FOUND', message: 'Route not found.', requestId: request.id })
  })

  const active = new WeakMap<FastifyRequest, Awaited<ReturnType<typeof beginWrite>> & { key: string }>()
  function finish(request: FastifyRequest) {
    const pending = active.get(request)
    if (pending) {
      active.delete(request)
      pending.close()
    }
  }

  app.addHook('onRoute', options => {
    if (!options.url.startsWith('/v1/')) return
    const mutates = [options.method].flat().some(method => mutationMethods.has(method))
    options.schema = {
      security: openApiSecurity,
      ...options.schema,
      ...(mutates && !options.schema?.headers ? { headers: mutationHeaders } : {}),
    }
    if (!mutates) return
    const handler = options.handler
    options.handler = async function (request, reply) {
      if (!mutationMethods.has(request.method)) return handler.call(this, request, reply)
      const key = idempotencyKey.safeParse(request.headers['idempotency-key'])
      if (!key.success) fail(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Supply an Idempotency-Key of 1 to 128 visible ASCII characters.')
      const identity = actor(request)
      const fingerprint = hash(JSON.stringify([
        request.method, request.routeOptions.url, request.params, request.query, request.body,
      ], (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]))
        : value))
      const write = await beginWrite()
      const { client } = write
      active.set(request, { ...write, key: key.data })
      reply.raw.once('close', () => finish(request))
      try {
        if (reply.raw.destroyed) throw new Error('Client disconnected')
        const id = [identity.userId, identity.kind, key.data]
        const claim = client.query(`INSERT INTO idempotency_records (user_id, actor_kind, key, fingerprint)
          VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [...id, fingerprint])
        if (!claim.rowCount) {
          const { rows: [stored] } = client.query<StoredResponse>(`SELECT fingerprint, status, content_type, body
            FROM idempotency_records WHERE user_id = $1 AND actor_kind = $2 AND key = $3`, id)
          finish(request)
          if (stored.fingerprint !== fingerprint) {
            fail(409, 'IDEMPOTENCY_CONFLICT', 'This key was already used with a different request.')
          }
          if (stored.content_type) reply.type(stored.content_type)
          return reply.code(stored.status).send(stored.body ?? undefined)
        }
        return await transaction.run(client, () => handler.call(this, request, reply))
      } catch (error) {
        finish(request)
        throw error
      }
    }
  })

  app.addHook('onSend', async (request, reply, payload) => {
    const pending = active.get(request)
    if (!pending) return payload
    if (reply.raw.destroyed || reply.statusCode < 200 || reply.statusCode >= 300) {
      finish(request)
      return payload
    }
    // Fastify has serialized the result. Commit it with the domain writes before replying.
    const { client, key } = pending
    try {
      const identity = actor(request)
      client.query(`UPDATE idempotency_records SET status = $4, content_type = $5, body = $6
        WHERE user_id = $1 AND actor_kind = $2 AND key = $3`, [
        identity.userId, identity.kind, key, reply.statusCode, reply.getHeader('content-type') ?? null, payload ?? null,
      ])
      client.exec('COMMIT')
    } finally {
      finish(request)
    }
    return payload
  })

  app.get('/healthz', { schema: { response: { 200: z.object({ ok: z.literal(true) }) } } }, async () => {
    await db.query('SELECT 1')
    return { ok: true as const }
  })
  app.get('/openapi.json', { schema: { hide: true } }, async () => app.swagger())
  registerComparison(app)
  registerCatalog(app, buyerDispatch?.buyerId)
  registerTransactions(app, buyerDispatch?.buyerId)
  if (buyerDispatch) startBuyerDispatch(app, buyerDispatch)
  await registerVoiceReview(app, voiceReview)
  registerMeetups(app)
  registerPayments(app)
  registerVoice(app, buyerDispatch?.buyerId)
  registerChats(app)
  return app
}
