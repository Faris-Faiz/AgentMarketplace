import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { DealError, firmPrice } from './deals.ts';
import type { IntentGuard } from './intent.ts';
import type { PriceStrategy } from './strategy.ts';
import { authorized, body, send } from './service.ts';

const id = z.uuid();
const revision = z.int().nonnegative();
const instant = z.iso.datetime({ offset: true });
const dateWindow = z.strictObject({ startAt: instant, endAt: instant, timeZone: z.string().min(1).max(120) });
const field = z.string().min(1).max(120);
const input = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('listing.question'), negotiationId: id, listingId: id,
    questions: z.array(field).min(1).max(50) }),
  z.strictObject({ type: z.literal('offer.propose'), negotiationId: id, offerId: id, expectedRevision: revision }),
  z.strictObject({ type: z.literal('deal.approved'), negotiationId: id, dealId: id }),
  z.strictObject({ type: z.literal('meetup.options.request'), dealId: id, dateWindow, timeZone: field }),
]);
type Input = z.infer<typeof input>;
const message = z.object({ kind: z.literal('message'), role: z.literal('user'), messageId: field,
  contextId: field.optional(), parts: z.tuple([z.object({ kind: z.literal('data'), data: input })]) });
const rpc = z.object({ jsonrpc: z.literal('2.0'), id: z.union([z.string(), z.int()]), method: z.string(), params: z.unknown() });
const offer = z.object({ id, negotiationId: id, revision, kind: z.enum(['propose', 'counter', 'firm']),
  listingRevision: revision, amountMinor: z.int().positive(), currency: z.literal('MYR'), expiresAt: instant });
const listing = z.object({ id, title: z.string().default('Listing'), sellerAgentId: id, floorMinor: z.int().positive(), askingMinor: z.int().positive(),
  revision, status: z.string(), attributes: z.record(z.string(), z.union([z.boolean(), z.number(), z.string()])) });
const negotiation = z.object({ id, listingId: id, buyerId: id, status: z.string(), revision });
const deal = z.object({ id, negotiationId: id, buyerId: id, sellerAgentId: id, status: z.literal('approved') });
const slot = z.object({ id, startsAt: instant, endsAt: instant, timeZone: z.string() });
const slotPage = z.object({ items: z.array(slot), nextCursor: id.nullable() });
const options = z.object({ dealId: id, slotIds: z.array(id), expiresAt: instant });
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
type Config = { platformOrigin: string; platformToken: string; sellerAgentId: string; buyerId: string;
  buyerToken: string; url: string; guard: IntentGuard; strategy?: PriceStrategy; databasePath?: string; replyDelayMs?: number };
type Plan = { path: string; body: object };
type Row = { id: string; context: string; data: string; state: string; plan: string | null;
  response: string | null; error: string | null };

export function platformSellerServer(config: Config) {
  const origin = new URL(config.platformOrigin);
  if (origin.username || origin.password || (origin.protocol !== 'https:' &&
      !(origin.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname)))) {
    throw new Error('Platform origin requires HTTPS or loopback HTTP');
  }
  id.parse(config.buyerId);
  id.parse(config.sellerAgentId);
  if (config.buyerToken.length < 24 || config.platformToken.length < 24 || config.buyerToken === config.platformToken) {
    throw new Error('Distinct buyer peer and seller platform credentials of at least 24 characters are required');
  }
  const db = new DatabaseSync(config.databasePath ?? ':memory:');
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS seller_messages (
      id TEXT PRIMARY KEY, owner TEXT NOT NULL, context TEXT NOT NULL, data TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'submitted', plan TEXT, response TEXT, error TEXT
    )`);
  const owner = digest(origin.origin, config.sellerAgentId, config.buyerId);
  const read = (taskId: string) => db.prepare('SELECT * FROM seller_messages WHERE id=? AND owner=?')
    .get(taskId, owner) as Row | undefined;
  const inFlight = new Map<string, Promise<void>>();

  async function api<S extends z.ZodType>(path: string, schema: S, write?: { body: object; key: string }): Promise<z.output<S>> {
    const response = await fetch(new URL('/v1' + path, origin), {
      redirect: 'error', signal: AbortSignal.timeout(10_000), method: write ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + config.platformToken,
        ...(write && { 'content-type': 'application/json', 'idempotency-key': write.key }) },
      body: write ? JSON.stringify(write.body) : undefined,
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new DealError(response.status, 'platform_' + response.status);
    }
    const result = schema.safeParse(await response.json());
    if (!result.success) throw new DealError(502, 'invalid_platform_response');
    return result.data;
  }

  async function run(row: Row) {
    const data: Input & { peerContextId?: string } = JSON.parse(row.data);
    async function enact(plan: Plan) {
      if (data.type === 'offer.propose') {
        const result = await api(plan.path, offer, { body: plan.body, key: row.id });
        return { type: 'offer.' + result.kind, negotiationId: result.negotiationId, offerId: result.id, revision: result.revision };
      }
      const result = await api(plan.path, options, { body: plan.body, key: row.id });
      return { type: 'meetup.options.reply', ...result };
    }
    async function mutate(plan: Plan) {
      db.prepare("UPDATE seller_messages SET plan=COALESCE(plan,?) WHERE id=? AND state='submitted'")
        .run(JSON.stringify(plan), row.id);
      const current = read(row.id)!;
      if (!current.plan) throw new DealError(409, 'task_canceled');
      return enact(JSON.parse(current.plan));
    }
    // A crash after a platform write replays the exact persisted payload and key.
    if (row.plan) return enact(JSON.parse(row.plan));
    const verdict = await config.guard({ recipient: 'seller', action: data.type,
      ...(data.type === 'listing.question' && { text: JSON.stringify(data.questions) }) });
    if (verdict !== 'allow') throw new DealError(verdict === 'block' ? 403 : 503,
      verdict === 'block' ? 'intent_blocked' : 'intent_check_unavailable');
    if (data.type === 'listing.question' || data.type === 'offer.propose') {
      const n = await api('/negotiations/' + data.negotiationId, negotiation);
      if (n.buyerId !== config.buyerId || n.id !== data.negotiationId || n.status !== 'open') throw new DealError(404, 'negotiation_unavailable');
      const item = await api('/listings/' + n.listingId, listing);
      if (item.id !== n.listingId || item.sellerAgentId !== config.sellerAgentId || item.status !== 'published') {
        throw new DealError(404, 'listing_unavailable');
      }
      if (data.type === 'listing.question') {
        if (data.listingId !== item.id) throw new DealError(404, 'listing_unavailable');
        const fields = [...new Set(data.questions)];
        return { type: 'listing.answer', negotiationId: n.id,
          verifiedAnswers: fields.filter(f => Object.hasOwn(item.attributes, f)).map(field => ({ field, value: item.attributes[field] })),
          unknownFields: fields.filter(f => !Object.hasOwn(item.attributes, f)) };
      }
      if (n.revision !== data.expectedRevision || data.expectedRevision < 1) throw new DealError(409, 'stale_offer');
      const path = '/negotiations/' + n.id + '/offers';
      // Three buyer rounds and two seller counters fit in one bounded history read.
      const { items, nextCursor } = await api(path + '?limit=6', z.object({
        items: z.array(offer), nextCursor: z.union([z.int(), z.string()]).nullable(),
      }));
      const proposals = items.filter(candidate => candidate.kind === 'propose');
      if (nextCursor !== null || proposals.length > 3) {
        return { type: 'offer.decline', negotiationId: n.id, reason: 'Negotiation round limit reached' };
      }
      const bid = proposals.at(-1);
      if (!bid || bid.id !== data.offerId || bid.negotiationId !== n.id || bid.kind !== 'propose' ||
          bid.revision !== data.expectedRevision || bid.listingRevision !== item.revision || Date.parse(bid.expiresAt) <= Date.now()) {
        throw new DealError(409, 'invalid_proposal');
      }
      const previous = proposals.at(-2);
      const improved = previous && bid.amountMinor - previous.amountMinor >= 500;
      const concede = improved && bid.amountMinor * 9 >= item.askingMinor * 7;
      let amountMinor = concede ? firmPrice(item.askingMinor, item.floorMinor, bid.amountMinor) : item.askingMinor;
      let firm = concede || proposals.length === 3;
      // The soul and skills choose the price; strategy.ts keeps it within floor, asking and the buyer's bid.
      const chosen = await config.strategy?.({
        item: item.title, askingMinor: item.askingMinor, floorMinor: item.floorMinor, round: proposals.length, rounds: 3,
        buyerBids: proposals.map(candidate => candidate.amountMinor),
        myOffers: items.filter(candidate => candidate.kind !== 'propose').map(candidate => candidate.amountMinor),
      }, { amountMinor, firm });
      // Demo pacing: a short pause so a person can follow who says what.
      if (config.replyDelayMs) await delay(config.replyDelayMs);
      if (chosen) {
        amountMinor = chosen.amountMinor;
        firm = chosen.firm;
        // Reasoning stays on the seller's side of the audit trail; best effort.
        await api('/negotiations/' + n.id + '/messages', z.unknown(), { key: row.id + '-reasoning', body: { topic: 'strategy', private: true,
          text: 'Pricing at RM' + (amountMinor / 100).toFixed(2) + (chosen.firm ? ' (firm). ' : ' (counter). ') + chosen.rationale +
            (chosen.skills.length ? ' (Skills: ' + chosen.skills.join(', ') + '.)' : '') } }).catch(() => undefined);
        // What the seller actually says to the buyer, visible to both sides.
        if (chosen.message) {
          await api('/negotiations/' + n.id + '/messages', z.unknown(), { key: row.id + '-say', body: { topic: 'say', text: chosen.message } }).catch(() => undefined);
        }
      }
      if (config.replyDelayMs) await delay(config.replyDelayMs);
      const kind = amountMinor <= bid.amountMinor || firm || proposals.length === 3 ? 'firm' : 'counter';
      return mutate({ path, body: { expectedRevision: bid.revision, expectedListingRevision: item.revision, kind, amountMinor, currency: bid.currency,
        conditions: 'Paid in the app with ACP checkout before handover' } });
    }
    const agreed = await api('/deals/' + data.dealId, deal);
    if (agreed.id !== data.dealId || agreed.buyerId !== config.buyerId || agreed.sellerAgentId !== config.sellerAgentId ||
        (data.type === 'deal.approved' && agreed.negotiationId !== data.negotiationId)) throw new DealError(404, 'deal_unavailable');
    if (data.peerContextId && data.peerContextId !== digest(owner, agreed.negotiationId)) {
      throw new DealError(409, 'invalid_context');
    }
    if (data.type === 'deal.approved') return { type: data.type, dealId: agreed.id };
    const from = Math.max(Date.now(), Date.parse(data.dateWindow.startAt));
    const until = Date.parse(data.dateWindow.endAt);
    if (from >= until || data.timeZone !== data.dateWindow.timeZone) throw new DealError(400, 'invalid_meetup_window');
    const slotIds: string[] = [];
    let cursor: string | null = null;
    do {
      const page: z.infer<typeof slotPage> = await api('/agents/' + config.sellerAgentId +
        '/meetup-slots?limit=100' + (cursor ? '&cursor=' + cursor : ''), slotPage);
      for (const s of page.items) {
        if (s.timeZone === data.timeZone && Date.parse(s.startsAt) >= from && Date.parse(s.endsAt) <= until) slotIds.push(s.id);
        if (slotIds.length === 50) break;
      }
      cursor = page.nextCursor;
    } while (cursor && slotIds.length < 50);
    const expiresAt = new Date(Math.min(until, Date.now() + 15 * 60_000)).toISOString();
    if (!slotIds.length) return { type: 'meetup.options.reply', dealId: agreed.id, slotIds, expiresAt };
    return mutate({ path: '/deals/' + agreed.id + '/meetup-options', body: { slotIds, expiresAt } });
  }

  function start(row: Row) {
    if (row.state !== 'submitted') return;
    const pending = inFlight.get(row.id);
    if (pending) return pending;
    const work = run(row).then(response => {
      db.prepare("UPDATE seller_messages SET state='completed', response=? WHERE id=? AND state='submitted'")
        .run(JSON.stringify(response), row.id);
    }).catch(error => {
      if (error instanceof DealError && error.status < 500 && error.status !== 429) {
        db.prepare("UPDATE seller_messages SET state='failed',error=? WHERE id=? AND state='submitted'").run(error.message, row.id);
      } else throw new DealError(503, 'upstream_unavailable');
    }).finally(() => { inFlight.delete(row.id); });
    inFlight.set(row.id, work);
    return work;
  }

  const server = createServer(async (req, res) => {
    let rpcId: string | number | null = null;
    try {
      if (req.method === 'GET' && req.url === '/health') return send(res, 200, { status: 'ok' });
      if (req.method === 'GET' && req.url === '/.well-known/agent-card.json') return send(res, 200, {
        name: 'Marketplace seller', description: 'Negotiates platform offers and proposes seller meetup slots',
        protocolVersion: '0.3.0', version: '1.0.0', url: new URL('/a2a', config.url).href, preferredTransport: 'JSONRPC',
        capabilities: {}, defaultInputModes: ['application/json'], defaultOutputModes: ['application/json'],
        securitySchemes: { buyer: { type: 'http', scheme: 'bearer' } }, security: [{ buyer: [] }],
        skills: [{ id: 'seller', name: 'Marketplace seller', description: 'Questions, offers, and meetup options', tags: ['marketplace'] }],
      });
      if (req.method !== 'POST' || req.url !== '/a2a') return send(res, 404, { error: 'route_not_found' });
      authorized(req, config.buyerToken);
      const call = rpc.parse(await body(req));
      rpcId = call.id;
      let row: Row | undefined;
      if (call.method === 'message/send') {
        const { message: m } = z.object({ message }).parse(call.params);
        const data = m.parts[0].data;
        const context = m.contextId ?? digest(owner, 'negotiationId' in data ? data.negotiationId : data.dealId);
        if ('negotiationId' in data && context !== digest(owner, data.negotiationId)) throw new DealError(409, 'invalid_context');
        const taskId = digest(owner, m.messageId);
        const serialized = JSON.stringify({ ...data, ...(m.contextId && { peerContextId: m.contextId }) });
        db.prepare('INSERT OR IGNORE INTO seller_messages(id, owner, context, data) VALUES (?,?,?,?)')
          .run(taskId, owner, context, serialized);
        row = read(taskId)!;
        if (row.context !== context || row.data !== serialized) throw new DealError(409, 'message_id_reused');
      } else if (call.method === 'tasks/get' || call.method === 'tasks/cancel') {
        const { id } = z.object({ id: field }).parse(call.params);
        row = read(id);
        if (!row) throw new DealError(404, 'task_not_found');
        if (call.method === 'tasks/cancel') {
          const result = db.prepare("UPDATE seller_messages SET state='canceled' WHERE id=? AND state='submitted' AND plan IS NULL").run(row.id);
          if (!result.changes && row.state !== 'canceled') throw new DealError(409, 'task_cannot_be_canceled');
          row = read(row.id)!;
        }
      } else return send(res, 200, { jsonrpc: '2.0', id: rpcId, error: { code: -32601, message: 'method_not_found' } });
      const work = start(row);
      if (work) await Promise.race([work, delay(250, undefined, { ref: false })]);
      row = read(row.id)!;
      const reply = row.response && { kind: 'message', role: 'agent', messageId: row.id, contextId: row.context,
        parts: [{ kind: 'data', data: JSON.parse(row.response) }] };
      const result = call.method === 'message/send' && reply ? reply : { kind: 'task', id: row.id, contextId: row.context,
        status: { state: row.state === 'submitted' ? 'working' : row.state, ...(reply && { message: reply }),
          ...(row.error && { message: { kind: 'message', role: 'agent', messageId: row.id, contextId: row.context,
            parts: [{ kind: 'data', data: { code: row.error } }] } }) } };
      send(res, 200, { jsonrpc: '2.0', id: rpcId, result });
    } catch (error) {
      if (error instanceof DealError && (error.status === 401 || error.status >= 500)) return send(res, error.status, { error: error.message });
      send(res, 200, { jsonrpc: '2.0', id: rpcId, error: { code: -32602,
        message: error instanceof DealError ? error.message : 'invalid_request' } });
    }
  });
  server.once('close', () => void Promise.allSettled(inFlight.values()).then(() => db.close()));
  return server;
}
