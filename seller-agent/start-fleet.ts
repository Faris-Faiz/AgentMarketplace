// Runs several seller agents in one process for the demo: one per seller in platform/.sellers.json (written by
// `npm run db:seed-sellers`), each on its own port with its own persona. Prints the peers map the buyer worker needs.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { makeBrains } from './brains.ts';
import { personas, withPersona } from './persona.ts';
import { platformSellerServer } from './platform.ts';

const env = z.object({
  OPENAI_API_KEY: z.string().min(1), OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  PLATFORM_ORIGIN: z.url(), BUYER_USER_ID: z.uuid(), BUYER_PEER_TOKEN: z.string().min(24),
  FLEET_FILE: z.string().default(new URL('../platform/.sellers.json', import.meta.url).pathname),
  FLEET_BASE_PORT: z.coerce.number().int().min(1).max(65000).default(4320),
  FLEET_DB_DIR: z.string().default('.'),
  NEGOTIATION_PACE_MS: z.coerce.number().int().min(0).max(30_000).default(0),
}).parse(process.env);
const roster = z.object({ sellers: z.array(z.object({
  key: z.string(), name: z.string(), persona: z.enum(personas as [string, ...string[]]),
  agentId: z.uuid(), agentToken: z.string().min(24),
})) }).parse(JSON.parse(readFileSync(env.FLEET_FILE, 'utf8')));

const { guard, strategy } = makeBrains(env.OPENAI_API_KEY, env.OPENAI_MODEL);
const peers: Record<string, { endpoint: string; token: string }> = {};
roster.sellers.forEach((seller, index) => {
  const port = env.FLEET_BASE_PORT + index;
  platformSellerServer({
    platformOrigin: env.PLATFORM_ORIGIN, platformToken: seller.agentToken, sellerAgentId: seller.agentId,
    buyerId: env.BUYER_USER_ID, buyerToken: env.BUYER_PEER_TOKEN, url: 'http://127.0.0.1:' + port,
    databasePath: `${env.FLEET_DB_DIR}/seller-messages-${seller.key}.sqlite`, guard,
    strategy: withPersona(seller.persona as never, strategy), replyDelayMs: env.NEGOTIATION_PACE_MS,
  }).listen(port, '127.0.0.1', () => console.log(`${seller.name} (${seller.persona}) listening on ${port}`));
  peers[seller.agentId] = { endpoint: `http://127.0.0.1:${port}/a2a`, token: env.BUYER_PEER_TOKEN };
});
console.log('SELLER_PEERS_FLEET=' + JSON.stringify(peers));
