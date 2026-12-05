import { z } from 'zod';
import { makeBrains } from './brains.ts';
import { withPersona, personas } from './persona.ts';
import { platformSellerServer } from './platform.ts';

const env = z.object({
  OPENAI_API_KEY: z.string().min(1), OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  PLATFORM_ORIGIN: z.url(), SELLER_PLATFORM_TOKEN: z.string().min(24),
  SELLER_AGENT_ID: z.uuid(), BUYER_USER_ID: z.uuid(), BUYER_PEER_TOKEN: z.string().min(24),
  SELLER_ORIGIN: z.url().optional(), SELLER_DB_PATH: z.string().min(1).default('seller-messages.sqlite'),
  SELLER_PORT: z.coerce.number().int().min(1).max(65535).default(4310),
  SELLER_PERSONA: z.enum(personas as [string, ...string[]]).default('honest'),
  NEGOTIATION_PACE_MS: z.coerce.number().int().min(0).max(30_000).default(0),
}).safeParse(process.env);
if (!env.success) throw new Error('Invalid settings for ' + env.error.issues.map(issue => issue.path.join('.')).join(', '));
const config = env.data;
const { guard, strategy } = makeBrains(config.OPENAI_API_KEY, config.OPENAI_MODEL);
const server = platformSellerServer({
  platformOrigin: config.PLATFORM_ORIGIN, platformToken: config.SELLER_PLATFORM_TOKEN,
  sellerAgentId: config.SELLER_AGENT_ID, buyerId: config.BUYER_USER_ID, buyerToken: config.BUYER_PEER_TOKEN,
  url: config.SELLER_ORIGIN ?? 'http://127.0.0.1:' + config.SELLER_PORT, databasePath: config.SELLER_DB_PATH,
  guard, strategy: withPersona(config.SELLER_PERSONA as never, strategy), replyDelayMs: config.NEGOTIATION_PACE_MS,
});
server.listen(config.SELLER_PORT, '127.0.0.1', () => console.log('Platform seller listening on port ' + config.SELLER_PORT));
