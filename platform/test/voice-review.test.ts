import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import twilio from 'twilio'
import { buildApp } from '../src/app.ts'
import { demoAgentScopes } from '../src/auth.ts'
import { db, hash } from '../src/shared.ts'
import { voiceReviewConfig } from '../src/voice-review.ts'
import { fixtureVoiceReview, signedVoiceCallback } from '../fixtures/voice-review.ts'

function identity(role: 'buyer' | 'seller') {
  const { rows: [user] } = db.query('INSERT INTO accounts (role, display_name) VALUES ($1, $1) RETURNING id', [role])
  const session = randomBytes(32).toString('base64url')
  const agent = randomBytes(32).toString('base64url')
  db.query(`INSERT INTO credentials (user_id, kind, token_hash, scopes, expires_at) VALUES
    ($1, 'user', $2, '[]', '2099-01-01T00:00:00.000Z'), ($1, 'agent', $3, $4, '2099-01-01T00:00:00.000Z')`,
  [user.id, hash(session), hash(agent), JSON.stringify(demoAgentScopes[role])])
  return { id: user.id as string, session: 'Session ' + session, agent: 'Bearer ' + agent }
}

async function setup(t: TestContext) {
  const buyer = identity('buyer'), seller = identity('seller')
  const config = fixtureVoiceReview('http://127.0.0.1', buyer.id)
  const dial = t.mock.method(config, 'dial')
  const app = await buildApp({ voiceReview: config })
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  config.origin = origin
  t.after(() => app.close())
  function post(path: string, authorization: string, payload: object, key: string = randomUUID()) {
    return app.inject({ method: 'POST', url: '/v1' + path, headers: { authorization, 'idempotency-key': key }, payload })
  }
  const get = (path: string, authorization: string = buyer.session) => app.inject({ url: '/v1' + path, headers: { authorization } })
  async function createApproval() {
    const insert = (sql: string, values: string[]) => db.query(sql + ' RETURNING id', values).rows[0].id as string
    const listingId = insert(`INSERT INTO listings (seller_id, title, asking_minor, floor_minor, status)
      VALUES ($1, 'Copper & brass lamp', 12000, 10000, 'published')`, [seller.id])
    const requestId = insert('INSERT INTO buyer_requests (buyer_id, budget_minor) VALUES ($1, 15000)', [buyer.id])
    const n = await post('/negotiations', buyer.agent, { buyerRequestId: requestId, listingId })
    const offers = '/negotiations/' + n.json().id + '/offers'
    const terms = { expectedRevision: 0, kind: 'firm', amountMinor: 10942, currency: 'MYR', conditions: 'Collect <before> noon' }
    const o = await post(offers, seller.agent, terms)
    assert.equal(o.statusCode, 201, o.body)
    const a = await post('/negotiations/' + n.json().id + '/approvals', buyer.agent, { offerId: o.json().id, offerRevision: 1 })
    assert.equal(a.statusCode, 201, a.body)
    const id = a.json().id as string, path = '/approvals/' + id
    const voice = path + '/voice-review'
    const trigger = (authorization = buyer.session) => post(voice, authorization, { consent: true, offerRevision: 1 })
    async function waitFor(state: string) {
      for (let i = 0; i < 100; i++) {
        const read = (await get(voice)).json()
        if (read.state === state) return read
        await delay(30)
      }
      assert.fail('Expected voice review state ' + state)
    }
    const verify = (digits: string, fields: Record<string, string> = {}, signed = true) =>
      signedVoiceCallback(origin, id, 'verify', { Digits: digits, ...fields }, signed)
    return { id, path, voice, listingId, offerId: o.json().id, offers, terms, trigger, waitFor, verify }
  }
  const a = await createApproval()
  return { buyer, seller, post, get, createApproval, dial, config, origin, a }
}

test('provider adapter sends the configured numbers and callback URLs through the Twilio SDK', async t => {
  const env = { VOICE_REVIEW_BUYER_ID: randomUUID(), VOICE_REVIEW_ORIGIN: 'https://voice.example',
    TWILIO_ACCOUNT_SID: 'AC' + '0'.repeat(32), TWILIO_API_KEY_SID: 'SK' + '0'.repeat(32),
    TWILIO_API_KEY_SECRET: 'local-provider-key', TWILIO_AUTH_TOKEN: 'local-signing-key',
    TWILIO_FROM_NUMBER: '+12025550100', TWILIO_TO_NUMBER: '+12025550101' }
  assert.equal(voiceReviewConfig({}), undefined)
  assert.throws(() => voiceReviewConfig({ ...env, VOICE_REVIEW_ORIGIN: 'https://user@voice.example/' }))
  const sent = t.mock.method(twilio.RequestClient.prototype, 'request', async () => ({ statusCode: 201, body: { sid: 'CAfixture' } }))
  const voice = voiceReviewConfig(env)!
  const base = env.VOICE_REVIEW_ORIGIN + '/voice/reviews/' + randomUUID()
  assert.equal(await voice.dial(base + '/start', base + '/status'), 'CAfixture')
  assert.equal(sent.mock.callCount(), 1)
  const [req] = sent.mock.calls[0].arguments
  assert.ok(req)
  const data = req.data as Record<string, string>
  assert.equal(req.method.toUpperCase(), 'POST')
  assert.match(req.uri, /\/Calls\.json$/)
  assert.equal(data.To, env.TWILIO_TO_NUMBER)
  assert.equal(data.From, env.TWILIO_FROM_NUMBER)
  assert.equal(data.Url, base + '/start')
  assert.equal(data.StatusCallback, base + '/status')
  assert.equal(req.logLevel, 'silent')
})

test('one signed-in consent calls once, verifies the keypad then reads the exact held offer; only the app decides', async t => {
  const { a, buyer, seller, post, get, createApproval, dial, origin } = await setup(t)
  assert.equal((await get(a.voice, identity('buyer').session)).json().enabled, false)
  assert.equal((await a.trigger(seller.session)).statusCode, 403)
  assert.equal((await a.trigger(identity('buyer').session)).statusCode, 403)
  assert.equal((await a.trigger(buyer.agent)).statusCode, 403)
  assert.equal((await a.trigger('')).statusCode, 401)
  for (const payload of [{ consent: false, offerRevision: 1 }, { consent: true, offerRevision: 1, to: 'unregistered' }]) {
    assert.equal((await post(a.voice, buyer.session, payload)).statusCode, 400)
  }
  assert.equal((await post(a.voice, buyer.session, { consent: true, offerRevision: 2 })).statusCode, 409)
  const key = randomUUID()
  for (const result of await Promise.all([a.trigger(), ...[key, key].map(k => post(a.voice, buyer.session, { consent: true, offerRevision: 1 }, k))])) {
    assert.equal(result.statusCode, 202, result.body)
  }
  const next = await createApproval()
  assert.equal((await next.trigger()).statusCode, 429)
  const { code } = await a.waitFor('calling')
  assert.match(code, /^\d{6}$/)
  const [start, status] = dial.mock.calls[0].arguments
  const base = origin + '/voice/reviews/' + a.id
  assert.deepEqual([start, status], [base + '/start', base + '/status'])
  const greeting = await (await fetch(start, { method: 'POST' })).text()
  assert.match(greeting, /Gather.*six digit code/)
  assert.ok(!greeting.split('<Say>')[1].includes(code))
  assert.doesNotMatch(greeting, /Copper|109\.42|noon|ringgit/)
  assert.equal((await a.verify(code, {}, false)).status, 403)
  for (const key of ['CallSid', 'AccountSid', 'To']) {
    assert.equal((await a.verify(code, { [key]: 'other' })).status, 403)
  }
  const terms = await (await a.verify(code)).text()
  assert.match(terms, /Copper &amp; brass lamp.*109\.42 Malaysian ringgit, MYR.*Collect &lt;before&gt; noon.*revision 1.*Approve purchase or Decline offer/)
  assert.equal(await (await a.verify(code)).text(), terms)
  assert.equal((await signedVoiceCallback(origin, a.id, 'status', { CallStatus: 'completed' })).status, 204)
  assert.equal((await get(a.path)).json().status, 'pending')
  assert.equal(dial.mock.callCount(), 1)
  const decision = await post(a.path + '/decision', buyer.session, { decision: 'yes', offerRevision: 1 })
  assert.equal(decision.json().decisionSource, 'app')
  assert.ok(decision.json().dealId)
  assert.doesNotMatch(await (await a.verify(code)).text(), /Copper|ringgit/)
})

for (const scenario of ['wrong code', 'missed call', 'expired offer', 'changed listing', 'superseded offer', 'uncertain dispatch']) {
  test(scenario + ' leaves the call unable to authorize or disclose the offer', async t => {
    const { a, post, get, dial, seller, origin, buyer } = await setup(t)
    if (scenario === 'uncertain dispatch') dial.mock.mockImplementation(async () => { throw new Error('fixture provider timeout') })
    assert.equal((await a.trigger()).statusCode, 202)
    if (scenario === 'uncertain dispatch') {
      await a.waitFor('ended')
      await a.trigger()
      assert.equal((await get(a.voice)).json().state, 'ended')
    } else {
      const { code } = await a.waitFor('calling')
      if (scenario === 'wrong code') await a.verify('000000')
      if (scenario === 'missed call') {
        for (let i = 0; i < 2; i++) await signedVoiceCallback(origin, a.id, 'status', { CallStatus: 'no-answer' })
      }
      if (scenario === 'expired offer') db.query("UPDATE offers SET expires_at = '2000-01-01T00:00:00.000Z' WHERE id = $1", [a.offerId])
      if (scenario === 'changed listing') db.query('UPDATE listings SET revision = revision + 1 WHERE id = $1', [a.listingId])
      if (scenario === 'superseded offer') {
        assert.equal((await post(a.offers, seller.agent, { ...a.terms, expectedRevision: 1, amountMinor: 11500 })).statusCode, 201)
      }
      const xml = await (await a.verify(code)).text()
      assert.doesNotMatch(xml, /Copper|ringgit|noon/)
    }
    assert.equal(dial.mock.callCount(), 1)
    const result = (await get(a.path)).json()
    assert.equal(result.dealId, null)
    assert.equal(result.decidedAt, null)
    if (['expired offer', 'changed listing', 'superseded offer'].includes(scenario)) {
      assert.equal((await post(a.path + '/decision', buyer.session, { decision: 'yes', offerRevision: 1 })).statusCode,
        scenario === 'expired offer' ? 410 : 409)
    } else assert.equal(result.status, 'pending')
  })
}

test('dispatcher skips a superseded queued consent and enforces the rolling daily buyer limit', async t => {
  const { a, createApproval, dial } = await setup(t)
  assert.equal((await a.trigger()).statusCode, 202)
  db.query('UPDATE listings SET revision = revision + 1 WHERE id = $1', [a.listingId])
  for (let i = 0; i < 100; i++) {
    if (db.query('SELECT state FROM voice_reviews WHERE approval_id = $1', [a.id]).rows[0].state === 'ended') break
    await delay(30)
  }
  assert.equal(db.query('SELECT state FROM voice_reviews WHERE approval_id = $1', [a.id]).rows[0].state, 'ended')
  assert.equal(dial.mock.callCount(), 0)
  let previous = a
  for (let i = 0; i < 2; i++) {
    db.query('UPDATE voice_reviews SET created_at = unixepoch() - 120 WHERE approval_id = $1', [previous.id])
    previous = await createApproval()
    assert.equal((await previous.trigger()).statusCode, 202)
  }
  db.query('UPDATE voice_reviews SET created_at = unixepoch() - 120 WHERE approval_id = $1', [previous.id])
  assert.equal((await (await createApproval()).trigger()).statusCode, 429)
})
