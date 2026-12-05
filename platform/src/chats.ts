import { z } from 'zod'
import { actor, fail, tx } from './shared.ts'
import type { App } from './shared.ts'

const uuid = z.uuid()
const params = z.object({ id: uuid })
const timestamp = z.iso.datetime({ offset: true })
// One thing to buy. A plan with several of these is bought as several requests, one negotiation each.
const planItem = z.object({
  query: z.string().trim().min(1).max(120),
  budgetMinor: z.int().min(1).max(2147483647),
  location: z.string().trim().max(120).nullable(),
  attributes: z.record(z.string().max(40), z.string().max(200)),
  why: z.string().trim().max(300).optional(),
  inShop: z.int().min(0).max(1000).optional(),
}).strict()
const brief = z.object({
  query: z.string().trim().min(1).max(120),
  budgetMinor: z.int().min(1).max(2147483647),
  currency: z.literal('MYR'),
  location: z.string().trim().max(120).nullable(),
  attributes: z.record(z.string().max(40), z.string().max(200)),
  items: z.array(planItem).min(1).max(12).optional(),
}).strict()
const summary = z.object({
  id: uuid, title: z.string(), requestId: uuid.nullable(), hasBrief: z.boolean(), updatedAt: timestamp,
  state: z.enum(['approval', 'meetup', 'plan', 'reply', 'working', 'done', 'idle']),
})
const choices = z.array(z.string().trim().min(1).max(80)).max(4)
const message = z.object({ id: z.int(), role: z.enum(['user', 'agent']), text: z.string(), at: timestamp, choices })
const thread = summary.extend({ brief: brief.nullable(), messages: z.array(message), requestIds: z.array(uuid) })

type ThreadRow = { id: string; title: string; brief: string | null; request_id: string | null; updated_at: string }
const now = "strftime('%Y-%m-%dT%H:%M:%fZ','now')"
const maxThreads = 100
const maxMessages = 500

function buyer(request: Parameters<typeof actor>[0]) {
  const who = actor(request)
  if (who.kind !== 'user' || who.role !== 'buyer') fail(403, 'FORBIDDEN', 'A signed-in buyer is required.')
  return who.userId
}

export function registerChats(app: App) {
  type Q = { query: <R>(sql: string, params?: readonly unknown[]) => { rows: R[] } }
  // approval/meetup/plan/reply need the human; working and done do not.
  const stateOf = (c: Q, row: ThreadRow) => {
    const count = (sql: string) => c.query<{ n: number }>(sql, [row.id]).rows[0].n
    const linked = `FROM chat_request_links l JOIN negotiations n ON n.buyer_request_id = l.request_id
      JOIN offers o ON o.negotiation_id = n.id JOIN approvals a ON a.offer_id = o.id WHERE l.thread_id = $1`
    if (count(`SELECT count(*) AS n ${linked} AND a.status = 'pending' AND n.status = 'open'
      AND o.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`) > 0) return 'approval' as const
    const deals = `FROM chat_request_links l JOIN negotiations n ON n.buyer_request_id = l.request_id
      JOIN deals d ON d.listing_id = n.listing_id AND d.buyer_id = n.buyer_id WHERE l.thread_id = $1`
    const open = count(`SELECT count(*) AS n ${deals} AND NOT EXISTS (SELECT 1 FROM meetups m WHERE m.deal_id = d.id AND m.status = 'confirmed')`)
    if (open > 0) return 'meetup' as const
    const requests = count('SELECT count(*) AS n FROM chat_request_links WHERE thread_id = $1')
    if (requests === 0) {
      if (row.brief !== null) return 'plan' as const
      const [last] = c.query<{ role: string }>('SELECT role FROM chat_messages WHERE thread_id = $1 ORDER BY id DESC LIMIT 1', [row.id]).rows
      return last?.role === 'agent' && count('SELECT count(*) AS n FROM chat_messages WHERE thread_id = $1 AND role = \'user\'') > 0
        ? 'reply' as const : 'idle' as const
    }
    const live = count(`SELECT count(*) AS n FROM chat_request_links l WHERE l.thread_id = $1 AND NOT EXISTS (
      SELECT 1 FROM negotiations n JOIN deals d ON d.listing_id = n.listing_id AND d.buyer_id = n.buyer_id
      WHERE n.buyer_request_id = l.request_id)`)
    return live > 0 ? 'working' as const : 'done' as const
  }
  const toSummary = (c: Q, row: ThreadRow) => ({
    id: row.id, title: row.title, requestId: row.request_id, hasBrief: row.brief !== null, updatedAt: row.updated_at,
    state: stateOf(c, row),
  })
  const load = (c: { query: <R>(sql: string, params?: readonly unknown[]) => { rows: R[] } }, id: string, userId: string) => {
    const [row] = c.query<ThreadRow>('SELECT * FROM chat_threads WHERE id = $1 AND buyer_id = $2', [id, userId]).rows
    return row ?? fail(404, 'NOT_FOUND', 'Resource not found')
  }
  const full = (c: Parameters<typeof load>[0], id: string, userId: string) => {
    const row = load(c, id, userId)
    const messages = c.query<{ id: number; role: 'user' | 'agent'; text: string; at: string; choices: string | null }>(
      'SELECT id, role, text, at, choices FROM chat_messages WHERE thread_id = $1 ORDER BY id', [id]).rows
      .map(row => ({ ...row, choices: row.choices ? JSON.parse(row.choices) as string[] : [] }))
    const requestIds = c.query<{ request_id: string }>(
      'SELECT request_id FROM chat_request_links WHERE thread_id = $1 ORDER BY position, rowid', [id]).rows.map(link => link.request_id)
    return { ...toSummary(c, row), brief: row.brief ? JSON.parse(row.brief) : null, messages, requestIds }
  }

  app.get('/v1/chats', { schema: { response: { 200: z.object({ items: z.array(summary) }) } } }, async req => {
    const userId = buyer(req)
    return tx(c => ({ items: c.query<ThreadRow>(
      'SELECT * FROM chat_threads WHERE buyer_id = $1 ORDER BY updated_at DESC, rowid DESC LIMIT $2', [userId, maxThreads]).rows.map(row => toSummary(c, row)) }))
  })

  app.post('/v1/chats', { schema: { response: { 201: thread } } }, async (req, reply) => {
    const userId = buyer(req)
    const created = await tx(c => {
      if (c.query<{ n: number }>('SELECT count(*) AS n FROM chat_threads WHERE buyer_id = $1', [userId]).rows[0].n >= maxThreads) {
        fail(409, 'TOO_MANY_CHATS', 'Remove an old chat before starting another.')
      }
      const [row] = c.query<{ id: string }>('INSERT INTO chat_threads (buyer_id) VALUES ($1) RETURNING id', [userId]).rows
      return full(c, row.id, userId)
    })
    return reply.code(201).send(created)
  })

  app.get('/v1/chats/:id', { schema: { params, response: { 200: thread } } }, async req => {
    const userId = buyer(req)
    return tx(c => full(c, req.params.id, userId))
  })

  app.post('/v1/chats/:id/messages', { schema: {
    params,
    body: z.strictObject({ role: z.enum(['user', 'agent']), text: z.string().trim().min(1).max(2000), choices: choices.optional() }),
    response: { 201: message },
  } }, async (req, reply) => {
    const userId = buyer(req)
    const created = await tx(c => {
      load(c, req.params.id, userId)
      const count = c.query<{ n: number }>('SELECT count(*) AS n FROM chat_messages WHERE thread_id = $1', [req.params.id]).rows[0].n
      if (count >= maxMessages) fail(409, 'CHAT_FULL', 'This chat is full. Start a new one.')
      c.query(`UPDATE chat_threads SET updated_at = ${now} WHERE id = $1`, [req.params.id])
      const row = c.query<{ id: number; role: 'user' | 'agent'; text: string; at: string }>(
        'INSERT INTO chat_messages (thread_id, role, text, choices) VALUES ($1, $2, $3, $4) RETURNING id, role, text, at',
        [req.params.id, req.body.role, req.body.text, req.body.choices?.length ? JSON.stringify(req.body.choices) : null]).rows[0]
      return { ...row, choices: req.body.choices ?? [] }
    })
    return reply.code(201).send(created)
  })

  // Updates the agent's working brief, the title, or links the buyer request this chat produced.
  app.patch('/v1/chats/:id', { schema: {
    params,
    body: z.strictObject({
      title: z.string().trim().min(1).max(80).optional(),
      brief: brief.nullable().optional(),
      requestId: uuid.optional(),
    }),
    response: { 200: thread },
  } }, async req => {
    const userId = buyer(req)
    return tx(c => {
      const row = load(c, req.params.id, userId)
      const body = req.body
      if (body.requestId !== undefined) {
        if (row.request_id) fail(409, 'CONFLICT', 'This chat already has a request.')
        if (!c.query('SELECT 1 FROM buyer_requests WHERE id = $1 AND buyer_id = $2', [body.requestId, userId]).rows.length) {
          fail(404, 'NOT_FOUND', 'Resource not found')
        }
        if (c.query('SELECT 1 FROM chat_threads WHERE request_id = $1', [body.requestId]).rows.length) {
          fail(409, 'CONFLICT', 'That request already belongs to a chat.')
        }
      }
      if (body.requestId !== undefined) {
        c.query('INSERT INTO chat_request_links (thread_id, request_id, position) VALUES ($1, $2, 0)', [row.id, body.requestId])
      }
      c.query(`UPDATE chat_threads SET title = $2, brief = $3, request_id = $4, updated_at = ${now} WHERE id = $1`, [
        row.id, body.title ?? row.title,
        body.brief === undefined ? row.brief : body.brief === null ? null : JSON.stringify(body.brief),
        body.requestId ?? row.request_id,
      ])
      return full(c, row.id, userId)
    })
  })

  // Links another request to this chat, so one conversation can run a whole shopping plan.
  app.post('/v1/chats/:id/requests', { schema: {
    params, body: z.strictObject({ requestId: uuid }), response: { 201: thread },
  } }, async (req, reply) => {
    const userId = buyer(req)
    const result = await tx(c => {
      const row = load(c, req.params.id, userId)
      const { requestId } = req.body
      if (!c.query('SELECT 1 FROM buyer_requests WHERE id = $1 AND buyer_id = $2', [requestId, userId]).rows.length) fail(404, 'NOT_FOUND', 'Resource not found')
      if (c.query('SELECT 1 FROM chat_request_links WHERE request_id = $1', [requestId]).rows.length) fail(409, 'CONFLICT', 'That request already belongs to a chat.')
      const { n } = c.query<{ n: number }>('SELECT count(*) AS n FROM chat_request_links WHERE thread_id = $1', [row.id]).rows[0]
      if (n >= 12) fail(409, 'TOO_MANY_REQUESTS', 'A chat can run at most 12 requests.')
      c.query('INSERT INTO chat_request_links (thread_id, request_id, position) VALUES ($1, $2, $3)', [row.id, requestId, n])
      if (!row.request_id) c.query('UPDATE chat_threads SET request_id = $2 WHERE id = $1', [row.id, requestId])
      c.query(`UPDATE chat_threads SET updated_at = ${now} WHERE id = $1`, [row.id])
      return full(c, row.id, userId)
    })
    return reply.code(201).send(result)
  })

  // Removes only the conversation. A request already sent keeps running.
  app.delete('/v1/chats/:id', { schema: { params, response: { 204: z.null() } } }, async (req, reply) => {
    const userId = buyer(req)
    await tx(c => {
      load(c, req.params.id, userId)
      c.query('DELETE FROM chat_request_links WHERE thread_id = $1', [req.params.id])
      c.query('DELETE FROM chat_messages WHERE thread_id = $1', [req.params.id])
      c.query('DELETE FROM chat_threads WHERE id = $1', [req.params.id])
    })
    return reply.code(204).send(null)
  })
}
