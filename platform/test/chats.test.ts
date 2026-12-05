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
