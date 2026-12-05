import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { buildApp } from '../src/app.ts'
import { db, hash } from '../src/shared.ts'
import { twilioSignature } from '../src/voice.ts'

const origin = 'https://voice.example.test'
const authToken = 'twilio-auth-fixture'
const account = 'AC' + 'a'.repeat(32)

function setup(withApproval = true) {
  const expiresAt = new Date(Date.now() + 3_600_000).toISOString()
  function user(role: 'buyer' | 'seller') {
    const id = randomUUID(), session = randomBytes(32).toString('base64url')
    db.query('INSERT INTO accounts (id, role, display_name) VALUES ($1, $2, $2)', [id, role])
    db.query("INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES ($1, $2, 'user', '[]', $3)", [hash(session), id, expiresAt])
    return { id, auth: `Session ${session}` }
  }
  const buyer = user('buyer'), seller = user('seller')
  const { rows: [listing] } = db.query<{ id: string }>(`INSERT INTO listings (seller_id, title, asking_minor, floor_minor, status)
    VALUES ($1, 'RTX 4070 Super', 300000, 270000, 'published') RETURNING id`, [seller.id])
  const { rows: [request] } = db.query<{ id: string }>('INSERT INTO buyer_requests (buyer_id, query, budget_minor) VALUES ($1, \'gpu\', 320000) RETURNING id', [buyer.id])
  const { rows: [negotiation] } = db.query<{ id: string }>(`INSERT INTO negotiations (buyer_request_id, listing_id, buyer_id, seller_id, status, revision)
    VALUES ($1, $2, $3, $4, 'open', 1) RETURNING id`, [request.id, listing.id, buyer.id, seller.id])
  const { rows: [offer] } = db.query<{ id: string }>(`INSERT INTO offers (negotiation_id, revision, kind, amount_minor, currency, listing_revision, item_title, conditions, expires_at)
    VALUES ($1, 1, 'firm', 285050, 'MYR', 1, 'RTX 4070 Super', 'Pickup at KL Sentral', $2) RETURNING id`, [negotiation.id, expiresAt])
  const agentToken = randomBytes(32).toString('base64url')
  db.query("INSERT INTO credentials (token_hash, user_id, kind, scopes, expires_at) VALUES ($1, $2, 'agent', $3, $4)",
    [hash(agentToken), buyer.id, JSON.stringify(['negotiations:write']), expiresAt])
  const approval = withApproval
    ? db.query<{ id: string }>('INSERT INTO approvals (offer_id, listing_id) VALUES ($1, $2) RETURNING id', [offer.id, listing.id]).rows[0].id : null
  return { buyer, approval: approval as string, listing: listing.id, negotiation: negotiation.id, offer: offer.id, agentAuth: `Bearer ${agentToken}` }
}

test('a buyer approves by phone: the call checks the code, reads the exact terms and records the decision', async t => {
  Object.assign(process.env, {
    TWILIO_ACCOUNT_SID: account, TWILIO_API_KEY_SID: 'SK' + 'b'.repeat(32), TWILIO_API_KEY_SECRET: 'secret',
    TWILIO_AUTH_TOKEN: authToken, TWILIO_FROM_NUMBER: '+15005550006', TWILIO_TO_NUMBER: '+60123456789', VOICE_PUBLIC_ORIGIN: origin,
  })
  const app = await buildApp()
  const realFetch = globalThis.fetch
  const dialed: { auth: string | null; body: URLSearchParams }[] = []
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (!String(input).startsWith('https://api.twilio.com/')) return realFetch(input, init)
    dialed.push({ auth: new Headers(init?.headers).get('authorization'), body: new URLSearchParams(String(init?.body)) })
    return new Response(JSON.stringify({ sid: 'CA' + 'c'.repeat(32) }), { status: 201 })
  }) as typeof fetch
  t.after(() => {
    globalThis.fetch = realFetch
    for (const name of ['TWILIO_ACCOUNT_SID', 'TWILIO_API_KEY_SID', 'TWILIO_API_KEY_SECRET', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER', 'TWILIO_TO_NUMBER', 'VOICE_PUBLIC_ORIGIN']) delete process.env[name]
    return app.close()
  })

  const { buyer, approval, listing } = setup()
  const idem = () => ({ authorization: buyer.auth, 'idempotency-key': randomUUID() })

  const queued = await app.inject({ method: 'POST', url: `/v1/approvals/${approval}/call`, headers: idem(), payload: {} })
  assert.equal(queued.statusCode, 201)
  const { id, code } = queued.json()
  assert.match(code, /^\d{6}$/)
  await new Promise(resolve => setTimeout(resolve, 100))
  assert.equal(dialed.length, 1)
  assert.equal(dialed[0].body.get('To'), '+60123456789')
  assert.equal(dialed[0].body.get('Url'), `${origin}/voice/${id}/start`)
  assert.match(dialed[0].auth ?? '', /^Basic /)
  const sid = 'CA' + 'c'.repeat(32)

  const polled = await app.inject({ method: 'GET', url: `/v1/approvals/${approval}/call`, headers: { authorization: buyer.auth } })
  assert.equal(polled.json().status, 'dialing')
  assert.equal(polled.json().code, code)

  // The first document is public and reveals nothing but the code prompt.
  const start = await app.inject({ method: 'POST', url: `/voice/${id}/start`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: `CallSid=${sid}` })
  assert.match(start.body, /six digit code/)
  assert.doesNotMatch(start.body, /RTX/)

  const hook = (path: string, form: Record<string, string>, signed = true) => app.inject({
    method: 'POST', url: path,
    headers: { 'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': signed ? twilioSignature(authToken, origin + path, form) : 'bad' },
    payload: new URLSearchParams(form).toString(),
  })
  const base = { AccountSid: account, CallSid: sid }

  assert.equal((await hook(`/voice/${id}/0`, { ...base, Digits: code }, false)).statusCode, 403)
  assert.equal((await hook(`/voice/${id}/0`, { ...base, CallSid: 'CA' + 'd'.repeat(32), Digits: code })).statusCode, 403)

  const wrong = await hook(`/voice/${id}/0`, { ...base, Digits: '000000' === code ? '111111' : '000000' })
  assert.match(wrong.body, /not correct/)
  const verified = await hook(`/voice/${id}/1`, { ...base, Digits: code })
  assert.match(verified.body, /RTX 4070 Super for exactly 2850 ringgit and 50 sen/)
  assert.match(verified.body, /Pickup at KL Sentral/)

  // Nothing is decided until a clear answer.
  assert.equal(db.query('SELECT status FROM approvals WHERE id = $1', [approval]).rows[0].status, 'pending')
  const decided = await hook(`/voice/${id}/2`, { ...base, Digits: '1' })
  assert.match(decided.body, /Approved/)
  assert.equal(db.query('SELECT status FROM approvals WHERE id = $1', [approval]).rows[0].status, 'approved')
  assert.equal(db.query('SELECT status FROM listings WHERE id = $1', [listing]).rows[0].status, 'sold')
  const event = db.query<{ body: string }>("SELECT body FROM negotiation_events WHERE kind = 'decision' ORDER BY id DESC LIMIT 1").rows[0]
  assert.equal(JSON.parse(event.body).via, 'phone')

  // A late status report keeps the recorded outcome; a replay cannot decide again.
  assert.equal((await hook(`/voice/${id}/status`, { ...base, CallStatus: 'completed' })).statusCode, 204)
  assert.match((await hook(`/voice/${id}/3`, { ...base, Digits: '2' })).body, /no longer active/)
  const final = await app.inject({ method: 'GET', url: `/v1/approvals/${approval}/call`, headers: { authorization: buyer.auth } })
  assert.deepEqual([final.json().status, final.json().outcome, final.json().code], ['done', 'approved', null])
})

test('phone approval is refused when Twilio is not configured and an unanswered call leaves the approval pending', async t => {
  const app = await buildApp()
  t.after(() => app.close())
  const { buyer, approval } = setup()
  const refused = await app.inject({ method: 'POST', url: `/v1/approvals/${approval}/call`,
    headers: { authorization: buyer.auth, 'idempotency-key': randomUUID() }, payload: {} })
  assert.equal(refused.statusCode, 503)
  assert.equal(refused.json().code, 'VOICE_DISABLED')
  assert.equal(db.query('SELECT status FROM approvals WHERE id = $1', [approval]).rows[0].status, 'pending')
})

test('when the buyer agent asks for approval the platform calls the buyer once, even if the request is replayed', async t => {
  Object.assign(process.env, {
    TWILIO_ACCOUNT_SID: account, TWILIO_API_KEY_SID: 'SK' + 'b'.repeat(32), TWILIO_API_KEY_SECRET: 'secret',
    TWILIO_AUTH_TOKEN: authToken, TWILIO_FROM_NUMBER: '+15005550006', TWILIO_TO_NUMBER: '+60123456789', VOICE_PUBLIC_ORIGIN: origin,
  })
  const app = await buildApp()
  const realFetch = globalThis.fetch
  let dials = 0
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (!String(input).startsWith('https://api.twilio.com/')) return realFetch(input, init)
    dials++
    return new Response(JSON.stringify({ sid: 'CA' + 'e'.repeat(32) }), { status: 201 })
  }) as typeof fetch
  t.after(() => {
    globalThis.fetch = realFetch
    for (const name of ['TWILIO_ACCOUNT_SID', 'TWILIO_API_KEY_SID', 'TWILIO_API_KEY_SECRET', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER', 'TWILIO_TO_NUMBER', 'VOICE_PUBLIC_ORIGIN']) delete process.env[name]
    return app.close()
  })
  const { buyer, negotiation, offer, agentAuth } = setup(false)
  const ask = () => app.inject({ method: 'POST', url: `/v1/negotiations/${negotiation}/approvals`,
    headers: { authorization: agentAuth, 'idempotency-key': 'ask-1' }, payload: { offerId: offer, offerRevision: 1 } })
  const first = await ask()
  assert.equal(first.statusCode, 201)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(dials, 1)
  assert.equal((await ask()).statusCode, 201)
  await new Promise(resolve => setTimeout(resolve, 150))
  assert.equal(dials, 1)
  const call = await app.inject({ method: 'GET', url: `/v1/approvals/${first.json().id}/call`, headers: { authorization: buyer.auth } })
  assert.equal(call.json().status, 'dialing')
})
