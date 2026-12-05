import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { signedVoiceCallback } from '../platform/fixtures/voice-review.ts'
import { openWorkspace, startDemo, stop } from './demo-stack.mjs'

const nav = (page, name) => page.getByRole('navigation').getByRole('button', { name, exact: true }).click()
const count = (state, table) => state.prepare('SELECT count(*) AS n FROM ' + table).get().n
const live = process.env.MARKETPLACE_LIVE_MODELS === '1'

async function withDemo(t, threeSellers) {
  const stack = await startDemo({ threeSellers, live: threeSellers && live })
  t.after(() => stack.cleanup())
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  t.after(() => browser.close())
  const state = new DatabaseSync(stack.filename, { readOnly: true })
  t.after(() => state.close())
  const sellerPage = await openWorkspace(browser, stack.webOrigin, stack.sellers[0])
  const buyerPage = await openWorkspace(browser, stack.webOrigin, stack.demo.buyer)
  return { stack, state, sellerPage, buyerPage }
}

async function finishTrade({ stack, state, sellerPage, buyerPage }, approve) {
  assert.equal(count(state, 'deals'), 0)
  assert.equal(count(state, 'meetups'), 0)
  await stop(stack.buyer)
  await approve.click()
  await buyerPage.getByRole('button', { name: 'View meetup' }).click()
  assert.equal(count(state, 'deals'), 1)
  assert.equal(count(state, 'meetups'), 0)
  const failedDispatch = state.prepare("SELECT id FROM buyer_dispatch WHERE json_extract(event, '$.type') = 'deal.approved' AND attempts > 0")
  for (let n = 0; !failedDispatch.get(); n++) {
    assert.ok(n < 100, 'expected an undelivered approval event while the buyer worker is down')
    await delay(100)
  }
  await stop(stack.api)
  await stack.startApi()
  await stack.startBuyer()
  await buyerPage.getByRole('radio', { name: /KL Sentral/ }).check({ timeout: 45000 })
  assert.equal(count(state, 'meetups'), 0)
  await buyerPage.getByRole('button', { name: 'Confirm meetup' }).click()
  await nav(sellerPage, 'Inbox')
  await sellerPage.getByRole('heading', { name: 'Meetup confirmed' }).waitFor()
  await sellerPage.getByRole('button', { name: 'View meetup details' }).click()
  for (const page of [buyerPage, sellerPage]) {
    const link = page.getByRole('link', { name: /Download calendar file/ })
    const response = await page.request.get(new URL(await link.getAttribute('href'), stack.webOrigin).href)
    assert.equal(response.status(), 200)
    const calendar = await response.text()
    assert.match(calendar, /BEGIN:VEVENT/)
    assert.match(calendar, /KL Sentral main concourse/)
  }
  assert.equal(count(state, 'deals'), 1)
  assert.equal(count(state, 'meetups'), 1)
  assert.equal(count(state, 'buyer_dispatch'), 0)
}

test('the original single-seller browser trade still works with the default seed', { timeout: 150_000 }, async t => {
  const demo = await withDemo(t, false)
  const { stack, sellerPage, buyerPage } = demo
  assert.deepEqual(Object.keys(stack.demo), ['buyer', 'seller', 'listingId', 'slotId'])
  await nav(sellerPage, 'New listing')
  await sellerPage.getByLabel('Title', { exact: true }).fill('Copper reading lamp')
  await sellerPage.getByLabel('Location', { exact: true }).fill('Kuala Lumpur')
  await sellerPage.getByLabel('Asking price (RM)').fill('129')
  await sellerPage.getByLabel('Private minimum price (RM)').fill('115')
  await sellerPage.getByRole('button', { name: 'Save draft' }).click()
  const listing = sellerPage.locator('article').filter({ hasText: 'Copper reading lamp' })
  await listing.getByRole('button', { name: 'Publish listing' }).click()
  await listing.getByText('published', { exact: true }).waitFor()
  await nav(buyerPage, 'New request')
  await buyerPage.getByLabel('Item you’re looking for').fill('Copper reading lamp')
  await buyerPage.getByLabel('Maximum budget (RM)').fill('149')
  await buyerPage.getByRole('button', { name: 'Create request' }).click()
  await buyerPage.getByRole('heading', { name: 'Your requests' }).waitFor()
  await nav(buyerPage, 'Approvals')
  const approve = buyerPage.getByRole('button', { name: /Approve purchase for RM\s*129\.00/ })
  await approve.waitFor({ timeout: 45000 })
  await finishTrade(demo, approve)
})

function sellerMessages(stack, seller) {
  const db = new DatabaseSync(join(stack.dir, seller.agentId + '.sqlite'), { readOnly: true })
  try {
    return db.prepare("SELECT data, response FROM seller_messages WHERE state = 'completed'").all()
      .map(({ data, response }) => ({ request: JSON.parse(data), reply: JSON.parse(response) }))
  } finally { db.close() }
}

test('three seller processes produce two firm prices, one exclusion and one voice-reviewed browser trade',
  { timeout: live ? 300_000 : 150_000 }, async t => {
  const demo = await withDemo(t, true)
  const { stack, state, buyerPage } = demo
  const [winner, runnerUp, excluded] = stack.sellers
  assert.equal(new Set(stack.sellers.map(seller => seller.userId)).size, 3)
  assert.equal(new Set(stack.sellers.map(seller => seller.agentId)).size, 3)
  assert.equal(count(state, 'listings'), 3)

  await nav(buyerPage, 'New request')
  await buyerPage.getByLabel('Item you’re looking for').fill('Copper reading lamp')
  await buyerPage.getByLabel('Maximum budget (RM)').fill('180')
  await buyerPage.getByLabel('Location (optional)').fill('Kuala Lumpur')
  await buyerPage.getByLabel('Required attribute name (optional)').fill('condition')
  const createRequest = buyerPage.getByRole('button', { name: 'Create request' })
  await createRequest.click()
  await buyerPage.getByRole('alert').getByText('Enter both a required attribute name and value.').waitFor()
  assert.equal(count(state, 'buyer_requests'), 0)
  await buyerPage.getByLabel('Required attribute value (optional)').fill('good')
  await createRequest.click()
  await buyerPage.getByRole('heading', { name: 'Your requests' }).waitFor()
  const request = state.prepare('SELECT id, attributes, budget_minor FROM buyer_requests').get()
  assert.deepEqual(JSON.parse(request.attributes), { condition: 'good' })
  assert.equal(request.budget_minor, 18000)

  const comparison = buyerPage.getByRole('region', { name: 'Seller comparison' })
  await comparison.getByRole('heading', { name: 'Seller comparison' }).waitFor({ timeout: 45000 })
  for (const [seller, outcome, quote] of [
    [winner, 'Winner', /^Firm quote · RM\s*120\.00$/],
    [runnerUp, 'Higher firm offer', /^Firm quote · RM\s*135\.00$/],
    [excluded, 'Excluded · Required attribute unverified (condition)', 'No verified firm quote'],
  ]) {
    const card = comparison.getByRole('listitem', { name: seller.displayName })
    await card.getByText(outcome, { exact: true }).waitFor({ timeout: live ? 180_000 : 45_000 })
    await card.getByText(quote, { exact: true }).waitFor()
  }
  await comparison.getByRole('listitem', { name: winner.displayName })
    .getByText(/^Savings vs budget · RM\s*60\.00$/).waitFor()

  await nav(buyerPage, 'Approvals')
  const approve = buyerPage.getByRole('button', { name: /Approve purchase for RM\s*120\.00/ })
  await approve.waitFor({ timeout: 45000 })
  await buyerPage.getByText('Payment at meetup', { exact: true }).waitFor()

  const listing = state.prepare('SELECT seller_id, asking_minor, attributes FROM listings WHERE id = ?').get(excluded.listingId)
  assert.deepEqual({ ...listing }, { seller_id: excluded.userId, asking_minor: 9000, attributes: '{}' })
  const negotiations = state.prepare('SELECT id, listing_id, seller_id FROM negotiations WHERE buyer_request_id = ?').all(request.id)
  assert.equal(negotiations.length, 3)
  for (const [seller, amount] of [[winner, 12000], [runnerUp, 13500]]) {
    const negotiation = negotiations.find(row => row.listing_id === seller.listingId)
    assert.equal(negotiation.seller_id, seller.userId)
    const firm = state.prepare("SELECT id, amount_minor FROM offers WHERE negotiation_id = ? AND kind = 'firm'").all(negotiation.id)
    assert.deepEqual(firm.map(offer => offer.amount_minor), [amount])
    assert.ok(sellerMessages(stack, seller).some(({ request, reply }) => request.type === 'offer.propose' &&
      request.negotiationId === negotiation.id && reply.type === 'offer.firm' && reply.offerId === firm[0].id))
  }
  const excludedNegotiation = negotiations.find(row => row.listing_id === excluded.listingId)
  assert.equal(excludedNegotiation.seller_id, excluded.userId)
  const messages = sellerMessages(stack, excluded)
  assert.equal(messages.length, 1)
  assert.deepEqual(messages[0], {
    request: { type: 'listing.question', negotiationId: excludedNegotiation.id, listingId: excluded.listingId, questions: ['condition'] },
    reply: { type: 'listing.answer', negotiationId: excludedNegotiation.id, verifiedAnswers: [], unknownFields: ['condition'] },
  })
  assert.equal(state.prepare('SELECT count(*) AS n FROM offers WHERE negotiation_id = ?').get(excludedNegotiation.id).n, 0)
  const approvals = () => state.prepare('SELECT listing_id, status, decision_source FROM approvals').all().map(row => ({ ...row }))
  assert.deepEqual(approvals(), [{ listing_id: winner.listingId, status: 'pending', decision_source: null }])

  const approval = state.prepare(`SELECT a.id, o.revision FROM approvals a JOIN offers o ON o.id = a.offer_id
    WHERE a.listing_id = ?`).get(winner.listingId)
  const voice = buyerPage.getByRole('region', { name: 'Voice review' })
  const requestCall = voice.getByRole('button', { name: 'Request review call' })
  await requestCall.waitFor()
  assert.equal(await requestCall.isEnabled(), false)
  await voice.getByRole('checkbox', { name: /Call my enrolled phone once/ }).check()
  await requestCall.click()
  const code = await voice.locator('strong').innerText()
  assert.match(code, /^\d{6}$/)
  const review = state.prepare('SELECT state, offer_revision FROM voice_reviews WHERE approval_id = ?')
  for (let n = 0; review.get(approval.id)?.state !== 'calling'; n++) {
    assert.ok(n < 100, 'expected the fixture provider to receive the consented review')
    await delay(100)
  }
  assert.equal(review.get(approval.id).offer_revision, approval.revision)
  const verification = await signedVoiceCallback(stack.apiOrigin, approval.id, 'verify', { Digits: code })
  assert.equal(verification.status, 200)
  const terms = await verification.text()
  assert.match(terms, /Item: Copper reading lamp – Ampang\. Price: 120\.00 Malaysian ringgit, MYR\. Seller conditions: Payment at meetup\./)
  assert.ok(terms.includes('Offer revision ' + approval.revision + '.'))
  assert.match(terms, /use Approve purchase or Decline offer/)
  assert.deepEqual(approvals(), [{ listing_id: winner.listingId, status: 'pending', decision_source: null }])
  await voice.getByText('Voice review complete. Your decision is still pending.').waitFor()
  await voice.getByRole('link', { name: 'Return to this approval' }).click()

  await finishTrade(demo, approve)
  assert.deepEqual(approvals(), [{ listing_id: winner.listingId, status: 'approved', decision_source: 'app' }])
  const deal = state.prepare('SELECT id, listing_id, seller_id FROM deals').get()
  assert.equal(deal.listing_id, winner.listingId)
  assert.equal(deal.seller_id, winner.userId)
  const sellerReplies = sellerMessages(stack, winner).filter(({ request }) => request.dealId === deal.id)
  assert.deepEqual(sellerReplies.map(({ reply }) => reply.type).sort(), ['deal.approved', 'meetup.options.reply'])
  assert.deepEqual(sellerReplies.find(({ reply }) => reply.type === 'meetup.options.reply').reply.slotIds, [winner.slotId])
  assert.equal(state.prepare('SELECT slot_id FROM meetups').get().slot_id, winner.slotId)
  const notifications = state.prepare('SELECT user_id, kind FROM notifications').all().map(row => ({ ...row }))
  assert.deepEqual(notifications, [{ user_id: winner.userId, kind: 'meetup.confirmed' }])
})
