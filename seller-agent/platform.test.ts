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
