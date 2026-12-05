import '../platform/db/preload-tests.ts'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Steps } from '../buyer-harness/dist/store.js'
import { PendingTask, Platform } from '../buyer-harness/dist/transport.js'
import { Workflow } from '../buyer-harness/dist/workflow.js'
import { buildApp } from '../platform/src/app.ts'
import { demoAgentScopes } from '../platform/src/auth.ts'
import { db, hash } from '../platform/src/shared.ts'
import { platformSellerServer } from '../seller-agent/platform.ts'

function account(role) {
  const userId = randomUUID()
  const agentId = randomUUID()
  const session = randomBytes(32).toString('base64url')
  const token = randomBytes(32).toString('base64url')
  db.query('INSERT INTO accounts (id, role, display_name) VALUES ($1,$2,$2)', [userId, role])
  db.query('INSERT INTO agents (id,user_id,name) VALUES ($1,$2,$3)', [agentId, userId, role])
  for (const [kind, secret, scopes] of [['user', session, []], ['agent', token, demoAgentScopes[role]]]) {
    db.query('INSERT INTO credentials (token_hash,user_id,kind,scopes,expires_at) VALUES ($1,$2,$3,$4,$5)',
      [hash(secret), userId, kind, JSON.stringify(scopes), new Date(Date.now() + 3600_000).toISOString()])
  }
  return { userId, agentId, session, token }
}

test('real buyer and seller negotiate an authoritative offer, then arrange a human-approved meetup', async t => {
  const buyer = account('buyer')
  const seller = account('seller')
  const app = await buildApp()
  const origin = await app.listen({ port: 0, host: '127.0.0.1' })
  t.after(() => app.close())
  const peerToken = randomBytes(32).toString('base64url')
  const actions = []
  const peer = platformSellerServer({
    platformOrigin: origin, platformToken: seller.token, sellerAgentId: seller.agentId,
    buyerId: buyer.userId, buyerToken: peerToken, url: 'http://127.0.0.1',
    guard: async ({ action }) => { actions.push(action); return 'allow' },
  })
  peer.listen(0, '127.0.0.1')
  await once(peer, 'listening')
  t.after(() => new Promise(resolve => peer.close(resolve)))

  async function api(session, path, body) {
    const response = await fetch(origin + '/v1' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Session ' + session, ...(body && {
        'Idempotency-Key': randomUUID(), 'Content-Type': 'application/json',
      }) },
      body: JSON.stringify(body),
    })
    const result = await response.json()
    assert.ok(response.ok, path + ' ' + JSON.stringify(result))
    return result
  }

  const item = await api(seller.session, '/listings', {
    title: 'Standing lamp', agentId: seller.agentId, askingMinor: 14000, floorMinor: 11500,
    location: 'Kuala Lumpur', attributes: { condition: 'good' },
  })
  await api(seller.session, '/listings/' + item.id + '/publish', { expectedRevision: item.revision })
  const slot = await api(seller.session, '/agents/' + seller.agentId + '/meetup-slots', {
    venue: 'KL Sentral', startsAt: new Date(Date.now() + 86400_000).toISOString(),
    endsAt: new Date(Date.now() + 88200_000).toISOString(), timeZone: 'Asia/Kuala_Lumpur',
  })
  const values = new Map()
  const contexts = new Map()
  const store = {
    async context(sellerId, neg) { return contexts.get(sellerId + neg) },
    async saveContext(sellerId, neg, ctx) { contexts.set(sellerId + neg, ctx) },
    async renew() {}, async read(job, name) { return values.get(job + name) },
    async save(job, _lease, name, value) { values.set(job + name, value) },
  }
  const worker = new Workflow(new Platform(new URL(origin), buyer.token), store, new Map([
    [seller.agentId, { endpoint: new URL('http://127.0.0.1:' + peer.address().port + '/a2a'), token: peerToken }],
  ]), { responses: { parse: async () => ({ output_parsed: { result: 'safe' } }) } }, 'offline')
  async function runJob(payload, jobId) {
    const steps = new Steps(store, jobId, 'lease')
    const deadline = Date.now() + 10_000
    while (true) {
      try {
        return await worker.run(payload, steps)
      } catch (error) {
        if (!(error instanceof PendingTask) || Date.now() >= deadline) throw error
        await delay(50)
      }
    }
  }
  async function search(attributes) {
    const request = await api(buyer.session, '/buyer-requests', {
      query: 'lamp', budgetMinor: 14900, currency: 'MYR', location: 'Kuala Lumpur', attributes,
    })
    return runJob({ type: 'buyer.requested', requestId: request.id, revision: request.revision }, request.id)
  }
  assert.equal((await search({ dimmable: true })).status, 'no_matching_firm_offer')
  assert.ok(actions.includes('listing.question'))
  const result = await search({ condition: 'good' })
  assert.equal(result.status, 'approval_requested')
  const approval = await api(buyer.session, '/approvals/' + result.approvalId)
  assert.equal(approval.status, 'pending')
  assert.ok(approval.amountMinor >= 11500 && approval.amountMinor <= 14900)
  const offers = await api(buyer.session, '/negotiations/' + approval.negotiationId + '/offers')
  assert.deepEqual(offers.items.map(o => o.kind), ['propose', 'counter', 'propose', 'firm'])
  const firm = offers.items.find(o => o.id === approval.offerId)
  assert.equal(firm.kind, 'firm')
  assert.equal(firm.actor, 'seller')
  assert.equal(firm.revision, approval.offerRevision)
  assert.equal(firm.amountMinor, approval.amountMinor)
  const { dealId } = await api(buyer.session, '/approvals/' + approval.id + '/decision',
    { decision: 'yes', offerRevision: firm.revision })
  const scheduled = await runJob({ type: 'deal.approved', dealId }, dealId)
  assert.equal(scheduled.status, 'awaiting_buyer_slot_selection')
  const options = await api(buyer.session, '/deals/' + dealId + '/meetup-options')
  assert.deepEqual(options.slotIds, [slot.id])
  const meetup = await api(buyer.session, '/deals/' + dealId + '/meetups', { slotId: slot.id })
  assert.equal(meetup.status, 'confirmed')
  const inbox = await api(seller.session, '/notifications')
  assert.ok(inbox.items.some(n => n.meetupId === meetup.id && n.kind === 'meetup.confirmed'))
})
