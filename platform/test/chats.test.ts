import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buildApp } from '../src/app.ts'
import { db, hash } from '../src/shared.ts'

test('buyer chats persist, stay private, link one request and delete cleanly', async t => {
  const app = await buildApp()
  t.after(() => app.close())
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  function account(role: 'buyer' | 'seller') {
    const id = randomUUID(), session = randomBytes(32).toString('base64url')
    db.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $2)', [id, role])
    db.query("INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES ($1, $2, 'user', '[]', $3)", [hash(session), id, expiresAt])
    return { id, auth: `Session ${session}` }
  }
  const buyer = account('buyer'), other = account('buyer'), seller = account('seller')
  const send = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, authorization: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { 'idempotency-key': randomUUID(), authorization } })

  assert.equal((await send('POST', '/v1/chats', seller.auth)).statusCode, 403)
  const a = (await send('POST', '/v1/chats', buyer.auth)).json()
  const b = (await send('POST', '/v1/chats', buyer.auth)).json()
  assert.equal(a.title, 'New chat')
  assert.equal((await send('POST', `/v1/chats/${a.id}/messages`, buyer.auth, { role: 'user', text: 'a lamp' })).statusCode, 201)
  assert.equal((await send('POST', `/v1/chats/${a.id}/messages`, other.auth, { role: 'user', text: 'spoof' })).statusCode, 404)

  const brief = { query: 'lamp', budgetMinor: 14900, currency: 'MYR', location: null, attributes: { colour: 'orange' } }
  const patched = await send('PATCH', `/v1/chats/${a.id}`, buyer.auth, { title: 'lamp', brief })
  assert.equal(patched.json().brief.attributes.colour, 'orange')
  assert.equal((await send('PATCH', `/v1/chats/${a.id}`, buyer.auth, { brief: { ...brief, budgetMinor: 0 } })).statusCode, 400)
  assert.equal((await send('PATCH', `/v1/chats/${a.id}`, buyer.auth, { brief: null })).json().brief, null)

  const { rows: [request] } = db.query<{ id: string }>('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 14900) RETURNING id', [buyer.id])
  const { rows: [foreign] } = db.query<{ id: string }>('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 100) RETURNING id', [other.id])
  assert.equal((await send('PATCH', `/v1/chats/${a.id}`, buyer.auth, { requestId: foreign.id })).statusCode, 404)
  assert.equal((await send('PATCH', `/v1/chats/${a.id}`, buyer.auth, { requestId: request.id })).json().requestId, request.id)
  assert.equal((await send('PATCH', `/v1/chats/${b.id}`, buyer.auth, { requestId: request.id })).statusCode, 409)

  const list = (await send('GET', '/v1/chats', buyer.auth)).json().items
  assert.deepEqual(list.map((item: { id: string }) => item.id), [a.id, b.id])
  assert.equal((await send('GET', '/v1/chats', other.auth)).json().items.length, 0)
  const read = (await send('GET', `/v1/chats/${a.id}`, buyer.auth)).json()
  assert.deepEqual(read.messages.map((m: { text: string }) => m.text), ['a lamp'])

  assert.equal((await send('DELETE', `/v1/chats/${a.id}`, other.auth)).statusCode, 404)
  assert.equal((await send('DELETE', `/v1/chats/${a.id}`, buyer.auth)).statusCode, 204)
  assert.equal((await send('GET', `/v1/chats/${a.id}`, buyer.auth)).statusCode, 404)
  assert.equal(db.query('SELECT 1 FROM buyer_requests WHERE id = $1', [request.id]).rowCount, 1)
})

test('one chat can run a plan of several requests, each linked once and only by its owner', async t => {
  const app = await buildApp()
  t.after(() => app.close())
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  function account() {
    const id = randomUUID(), session = randomBytes(32).toString('base64url')
    db.query("INSERT INTO accounts (id, role, display_name) VALUES ($1, 'buyer', 'buyer')", [id])
    db.query("INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES ($1, $2, 'user', '[]', $3)", [hash(session), id, expiresAt])
    return { id, auth: `Session ${session}` }
  }
  const buyer = account(), other = account()
  const send = (method: 'GET' | 'POST' | 'PATCH', url: string, authorization: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { 'idempotency-key': randomUUID(), authorization } })
  const chat = (await send('POST', '/v1/chats', buyer.auth)).json()
  const mine = [1, 2, 3].map(() => db.query<{ id: string }>('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 5000) RETURNING id', [buyer.id]).rows[0].id)
  const foreign = db.query<{ id: string }>('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 5000) RETURNING id', [other.id]).rows[0].id

  for (const id of mine) assert.equal((await send('POST', `/v1/chats/${chat.id}/requests`, buyer.auth, { requestId: id })).statusCode, 201)
  const full = (await send('GET', `/v1/chats/${chat.id}`, buyer.auth)).json()
  assert.deepEqual(full.requestIds, mine)
  assert.equal(full.requestId, mine[0])
  assert.equal((await send('POST', `/v1/chats/${chat.id}/requests`, buyer.auth, { requestId: mine[1] })).statusCode, 409)
  assert.equal((await send('POST', `/v1/chats/${chat.id}/requests`, buyer.auth, { requestId: foreign })).statusCode, 404)
  assert.equal((await send('POST', `/v1/chats/${chat.id}/requests`, other.auth, { requestId: foreign })).statusCode, 404)

  const plan = { query: 'AI build', budgetMinor: 800000, currency: 'MYR', location: null, attributes: {},
    items: [{ query: 'RTX 4070 Super', budgetMinor: 300000, location: null, attributes: {}, why: 'GPU', inShop: 1 }] }
  assert.equal((await send('PATCH', `/v1/chats/${chat.id}`, buyer.auth, { brief: plan })).json().brief.items[0].query, 'RTX 4070 Super')
  assert.equal((await send('PATCH', `/v1/chats/${chat.id}`, buyer.auth, { brief: { ...plan, items: [] } })).statusCode, 400)
})

test('an agent message can carry up to four tappable replies, returned with the chat', async t => {
  const app = await buildApp()
  t.after(() => app.close())
  const id = randomUUID(), session = randomBytes(32).toString('base64url')
  db.query("INSERT INTO accounts (id, role, display_name) VALUES ($1, 'buyer', 'buyer')", [id])
  db.query("INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES ($1, $2, 'user', '[]', $3)", [hash(session), id, new Date(Date.now() + 3_600_000).toISOString()])
  const send = (method: 'GET' | 'POST', url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { 'idempotency-key': randomUUID(), authorization: `Session ${session}` } })
  const chat = (await send('POST', '/v1/chats')).json()
  const choices = ['Raise my budget to RM9000', 'Skip the RTX 4090']
  assert.deepEqual((await send('POST', `/v1/chats/${chat.id}/messages`, { role: 'agent', text: 'Which way?', choices })).json().choices, choices)
  assert.equal((await send('POST', `/v1/chats/${chat.id}/messages`, { role: 'user', text: 'plain' })).json().choices.length, 0)
  assert.equal((await send('POST', `/v1/chats/${chat.id}/messages`, { role: 'agent', text: 'too many', choices: ['a', 'b', 'c', 'd', 'e'] })).statusCode, 400)
  const messages = (await send('GET', `/v1/chats/${chat.id}`)).json().messages
  assert.deepEqual(messages.map((message: { choices: string[] }) => message.choices), [choices, []])
})
