import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { platformSellerServer } from './platform.ts';

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  return 'http://127.0.0.1:' + addr.port;
}
const close = (server: Server) => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));

test('platform seller binds the buyer and listing, bargains from offer history, and replays a lost write after restart', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'seller-a2a-'));
  const sellerAgentId = randomUUID(), buyerId = randomUUID(), negotiationId = randomUUID(), listingId = randomUUID();
  const buyerToken = randomUUID(), platformToken = randomUUID(), otherId = randomUUID(), dealId = randomUUID();
  const writes = new Map<string, { payload: string; result: object }>();
  const expiresAt = new Date(Date.now() + 600_000).toISOString();
  const offers: { id: string; negotiationId: string; listingRevision: number; revision: number; kind: string;
    amountMinor: number; currency: string; expiresAt: string }[] = [];
  let participant = buyerId;
  let loseResponse = true;
  const platform = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + platformToken);
    res.setHeader('Content-Type', 'application/json');
    const path = req.url?.split('?')[0];
    if (path === '/v1/negotiations/' + negotiationId) return res.end(JSON.stringify({
      id: negotiationId, listingId, revision: offers.length, buyerId: participant, status: 'open' }));
    if (path === '/v1/listings/' + listingId) return res.end(JSON.stringify({
      id: listingId, sellerAgentId, floorMinor: 10000, askingMinor: 18000, revision: 4, status: 'published', attributes: { color: 'red' } }));
    if (path === '/v1/deals/' + dealId) return res.end(JSON.stringify({
      id: dealId, buyerId, sellerAgentId, negotiationId, status: 'approved' }));
    assert.equal(path, '/v1/negotiations/' + negotiationId + '/offers');
    if (req.method === 'GET') return res.end(JSON.stringify({ items: offers, nextCursor: null }));
    let payload = '';
    for await (const chunk of req) payload += chunk;
    const key = String(req.headers['idempotency-key']);
    const previous = writes.get(key);
    if (previous) {
      assert.equal(previous.payload, payload);
      return res.end(JSON.stringify(previous.result));
    }
    const body = JSON.parse(payload);
    assert.equal(body.expectedRevision, offers.length);
    assert.equal(body.expectedListingRevision, 4);
    const result = { ...body, id: randomUUID(), negotiationId, listingRevision: 4, revision: offers.length + 1, expiresAt };
    writes.set(key, { payload, result });
    offers.push(result);
    if (loseResponse) {
      loseResponse = false;
      res.statusCode = 503;
      return res.end('{}');
    }
    res.statusCode = 201;
    res.end(JSON.stringify(result));
  });
  const platformOrigin = await listen(platform);
  const config = { platformOrigin, platformToken, sellerAgentId, buyerId, buyerToken, url: platformOrigin,
    guard: async () => 'allow' as const, databasePath: join(folder, 'seller.sqlite') };
  let server = platformSellerServer(config);
  let endpoint = await listen(server);
  const rpc = async (data: object, messageId = randomUUID(), contextId?: string) => {
    const r = await fetch(endpoint + '/a2a', { method: 'POST', headers: { authorization: 'Bearer ' + buyerToken },
      body: JSON.stringify({ jsonrpc: '2.0', id: messageId, method: 'message/send', params: {
        message: { kind: 'message', role: 'user', messageId, contextId, parts: [{ kind: 'data', data }] } } }) });
    return { status: r.status, json: await r.json() };
  };
  const propose = (amountMinor: number) => {
    const bid = { kind: 'propose', currency: 'MYR', listingRevision: 4, revision: offers.length + 1,
      id: randomUUID(), negotiationId, amountMinor, expiresAt };
    offers.push(bid);
    return { type: 'offer.propose', negotiationId, offerId: bid.id, expectedRevision: bid.revision };
  };
  try {
    const question = { type: 'listing.question', negotiationId, listingId, questions: ['color', 'condition'] };
    participant = otherId;
    const denied = (await rpc(question)).json.result;
    assert.equal(denied.status.message.parts[0].data.code, 'negotiation_unavailable');
    participant = buyerId;
    const answer = (await rpc(question)).json.result;
    assert.deepEqual(answer.parts[0].data.verifiedAnswers, [{ field: 'color', value: 'red' }]);
    assert.deepEqual(answer.parts[0].data.unknownFields, ['condition']);
    const ack = { type: 'deal.approved', dealId, negotiationId };
    assert.equal((await rpc(ack, randomUUID(), answer.contextId)).json.result.parts[0].data.dealId, dealId);
    const dateWindow = { startAt: new Date().toISOString(), endAt: expiresAt, timeZone: 'Asia/Kuala_Lumpur' };
    const mismatched = (await rpc({ type: 'meetup.options.request', dealId, dateWindow, timeZone: dateWindow.timeZone },
      randomUUID(), otherId)).json.result;
    assert.equal(mismatched.status.message.parts[0].data.code, 'invalid_context');
    const first = propose(100), key = randomUUID();
    assert.equal((await rpc(first, key)).status, 503);
    assert.equal(offers.at(-1)?.amountMinor, 18000);
    await close(server);
    server = platformSellerServer(config);
    endpoint = await listen(server);
    const counter = (await rpc(first, key)).json.result;
    assert.equal(counter.parts[0].data.type, 'offer.counter');
    assert.deepEqual((await rpc(first, key)).json.result, counter);
    assert.equal((await rpc(question, key)).json.error.message, 'message_id_reused');
    assert.equal(writes.size, 1);
    const low = await rpc(propose(200));
    assert.equal(low.json.result.parts[0].data.type, 'offer.counter');
    assert.equal(offers.at(-1)?.amountMinor, 18000);
    const firm = await rpc(propose(15000));
    assert.equal(firm.json.result.parts[0].data.type, 'offer.firm');
    assert.equal(offers.at(-1)?.amountMinor, 15000);
    assert.equal(firm.json.result.parts[0].data.revision, 6);
  } finally {
    await close(server);
    await close(platform);
    await rm(folder, { recursive: true, force: true });
  }
});

test('typed scheduling uses the approved platform deal while negotiation messages still use intent screening', async t => {
  const buyerToken = randomUUID(), platformToken = randomUUID(), sellerAgentId = randomUUID(), buyerId = randomUUID();
  const dealId = randomUUID(), negotiationId = randomUUID(), slotId = randomUUID(), otherId = randomUUID();
  const timeZone = 'Asia/Kuala_Lumpur';
  const start = new Date(Date.now() + 60_000).toISOString();
  const end = new Date(Date.now() + 120_000).toISOString();
  const dateWindow = { startAt: new Date().toISOString(), endAt: end, timeZone };
  const slot = { id: slotId, startsAt: start, endsAt: end, timeZone };
  const approved = { id: dealId, buyerId, sellerAgentId, negotiationId, status: 'approved' };
  let platformDeal = approved;
  let dealReads = 0, optionWrites = 0;
  const platform = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, 'Bearer ' + platformToken);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/deals/' + dealId) {
      dealReads++;
      return res.end(JSON.stringify(platformDeal));
    }
    if (req.url === '/v1/agents/' + sellerAgentId + '/meetup-slots?limit=100') {
      return res.end(JSON.stringify({ items: [slot, { ...slot, id: otherId, timeZone: 'UTC' }], nextCursor: null }));
    }
    if (req.url === '/v1/deals/' + dealId + '/meetup-options' && req.method === 'POST') {
      let payload = '';
      for await (const chunk of req) payload += chunk;
      const { slotIds, expiresAt } = JSON.parse(payload);
      assert.deepEqual(slotIds, [slotId]);
      assert.equal(expiresAt, end);
      optionWrites++;
      return res.end(JSON.stringify({ dealId, slotIds, expiresAt }));
    }
    res.writeHead(404).end('{}');
  });
  const platformOrigin = await listen(platform);
  t.after(() => close(platform));
  let verdict: 'block' | 'unavailable' = 'block';
  const guardCalls: unknown[] = [];
  const server = platformSellerServer({ platformOrigin, platformToken, sellerAgentId, buyerId, buyerToken,
    url: platformOrigin, guard: async message => { guardCalls.push(message); return verdict; } });
  const endpoint = await listen(server);
  t.after(() => close(server));

  async function rpc(data: object, { token = buyerToken, contextId, role = 'user',
    parts = [{ kind: 'data', data }] as object[] }: {
    token?: string; contextId?: string; role?: string; parts?: object[];
  } = {}) {
    const messageId = randomUUID();
    const response = await fetch(endpoint + '/a2a', { method: 'POST', headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id: messageId, method: 'message/send', params: {
        message: { kind: 'message', role, messageId, contextId, parts } } }) });
    return { status: response.status, body: await response.json() };
  }
  const ack = { type: 'deal.approved', dealId, negotiationId };
  const request = { type: 'meetup.options.request', dealId, dateWindow, timeZone };
  const failure = (response: Awaited<ReturnType<typeof rpc>>) => response.body.result.status.message.parts[0].data.code;
  assert.equal((await rpc(ack, { token: platformToken })).status, 401);
  assert.equal((await rpc(ack, { role: 'agent' })).body.error.message, 'invalid_request');
  assert.equal((await rpc({ ...ack, dealId: 'invalid' })).body.error.message, 'invalid_request');
  assert.equal((await rpc({ ...ack, text: 'unexpected content' })).body.error.message, 'invalid_request');
  const text = { kind: 'text', text: 'unexpected content' };
  assert.equal((await rpc(ack, { parts: [{ kind: 'data', data: ack }, text] })).body.error.message, 'invalid_request');
  assert.equal((await rpc(ack, { parts: [{ kind: 'data', data: ack, text: text.text }] })).body.error.message, 'invalid_request');
  assert.equal((await rpc({ ...request, timeZone: '+08:00', dateWindow: { ...dateWindow, timeZone: '+08:00' } })).body.error.message, 'invalid_request');
  assert.equal((await rpc({ ...request, dateWindow: { ...dateWindow, timeZone: 'not a time zone' } })).body.error.message, 'invalid_request');
  assert.equal(dealReads, 0);

  assert.equal(failure(await rpc({ ...ack, dealId: otherId })), 'platform_404');
  assert.equal(failure(await rpc({ ...ack, negotiationId: otherId })), 'deal_unavailable');
  assert.equal((await rpc(ack, { contextId: otherId })).body.error.message, 'invalid_context');
  assert.equal(failure(await rpc(request, { contextId: otherId })), 'invalid_context');
  assert.equal(failure(await rpc({ ...request, timeZone: 'UTC' })), 'invalid_meetup_window');
  assert.equal(failure(await rpc({ ...request, dateWindow: { ...dateWindow, startAt: end } })), 'invalid_meetup_window');
  for (const wrongDeal of [
    { status: 'pending' }, { buyerId: otherId }, { sellerAgentId: otherId }, { id: otherId },
  ]) {
    platformDeal = { ...approved, ...wrongDeal };
    assert.equal(failure(await rpc(ack)), 'deal_unavailable');
    assert.equal(failure(await rpc(request)), 'deal_unavailable');
  }
  assert.equal(optionWrites, 0);

  platformDeal = approved;
  for (const modelVerdict of ['block', 'unavailable'] as const) {
    verdict = modelVerdict;
    const acknowledgement = (await rpc(ack)).body.result;
    assert.deepEqual(acknowledgement.parts[0].data, { type: 'deal.approved', dealId });
    const reply = (await rpc(request, { contextId: acknowledgement.contextId })).body.result;
    assert.equal(reply.contextId, acknowledgement.contextId);
    assert.deepEqual(reply.parts[0].data, { type: 'meetup.options.reply', dealId, slotIds: [slotId], expiresAt: end });
  }
  assert.equal(optionWrites, 2);
  assert.deepEqual(guardCalls, []);

  verdict = 'block';
  const question = { type: 'listing.question', negotiationId, listingId: otherId, questions: ['condition'] };
  assert.equal(failure(await rpc(question)), 'intent_blocked');
  assert.equal(failure(await rpc({ type: 'offer.propose', negotiationId, offerId: otherId, expectedRevision: 1 })), 'intent_blocked');
  verdict = 'unavailable';
  assert.equal((await rpc(question)).status, 503);
  assert.deepEqual(guardCalls, [
    { recipient: 'seller', action: 'listing.question', text: '["condition"]' },
    { recipient: 'seller', action: 'offer.propose' },
    { recipient: 'seller', action: 'listing.question', text: '["condition"]' },
  ]);
});
