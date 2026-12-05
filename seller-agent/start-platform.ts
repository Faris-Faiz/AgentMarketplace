import { z } from 'zod';
import { platformSellerServer } from './platform.ts';
import { createIntentGuard } from './intent.ts';
import { loadProfile } from './profile.ts';
import { createPriceStrategy } from './strategy.ts';
import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';

const env = z.object({
  OPENAI_API_KEY: z.string().min(1), OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  PLATFORM_ORIGIN: z.url(), SELLER_PLATFORM_TOKEN: z.string().min(24),
  SELLER_AGENT_ID: z.uuid(), BUYER_USER_ID: z.uuid(), BUYER_PEER_TOKEN: z.string().min(24),
  SELLER_ORIGIN: z.url().optional(), SELLER_DB_PATH: z.string().min(1).default('seller-messages.sqlite'),
  SELLER_PORT: z.coerce.number().int().min(1).max(65535).default(4310),
}).safeParse(process.env);
if (!env.success) throw new Error('Invalid settings for ' + env.error.issues.map(issue => issue.path.join('.')).join(', '));
const config = env.data;
const ai = new OpenAI({ apiKey: config.OPENAI_API_KEY, timeout: 12_000, maxRetries: 0 });
const verdict = z.object({ verdict: z.enum(['allow', 'block']) });
const guard = createIntentGuard(async (instructions, input) => {
  const reply = await ai.responses.parse({ model: config.OPENAI_MODEL, store: false, instructions,
    input: JSON.stringify(input), text: { format: zodTextFormat(verdict, 'seller_intent') } });
  return JSON.stringify(reply.output_parsed);
});
const profile = loadProfile(process.env.AGENT_PROFILE_DIR || new URL('../agents/seller/', import.meta.url));
console.log('Seller profile: ' + (profile.soul ? 'soul' : 'no soul') + ', ' + profile.skills.length + ' skills');
const price = z.object({ amountMinor: z.int(), firm: z.boolean(), rationale: z.string(), skills: z.array(z.string()) });
const strategy = createPriceStrategy(async (instructions, input) => {
  const reply = await ai.responses.parse({ model: config.OPENAI_MODEL, store: false, instructions,
    input: JSON.stringify(input), text: { format: zodTextFormat(price, 'seller_price') } });
  return JSON.stringify(reply.output_parsed);
}, profile);
const server = platformSellerServer({
  platformOrigin: config.PLATFORM_ORIGIN, platformToken: config.SELLER_PLATFORM_TOKEN,
  sellerAgentId: config.SELLER_AGENT_ID, buyerId: config.BUYER_USER_ID, buyerToken: config.BUYER_PEER_TOKEN,
  url: config.SELLER_ORIGIN ?? 'http://127.0.0.1:' + config.SELLER_PORT, databasePath: config.SELLER_DB_PATH,
  guard, strategy,
});
server.listen(config.SELLER_PORT, '127.0.0.1', () => console.log('Platform seller listening on port ' + config.SELLER_PORT));
