import { z } from 'zod';
import OpenAI from 'openai';
import { zodTextFormat } from 'openai/helpers/zod';
import { createIntentGuard } from './intent.ts';
import { loadProfile } from './profile.ts';
import { createPriceStrategy } from './strategy.ts';

// The model-backed intent guard and price strategy a seller agent runs on, shared by one agent or a whole fleet.
export function makeBrains(apiKey: string, model: string) {
  const ai = new OpenAI({ apiKey, timeout: 12_000, maxRetries: 0 });
  const verdict = z.object({ verdict: z.enum(['allow', 'block']) });
  const guard = createIntentGuard(async (instructions, input) => {
    const reply = await ai.responses.parse({ model, store: false, instructions,
      input: JSON.stringify(input), text: { format: zodTextFormat(verdict, 'seller_intent') } });
    return JSON.stringify(reply.output_parsed);
  });
  const profile = loadProfile(process.env.AGENT_PROFILE_DIR || new URL('../agents/seller/', import.meta.url));
  console.log('Seller profile: ' + (profile.soul ? 'soul' : 'no soul') + ', ' + profile.skills.length + ' skills');
  const price = z.object({ amountMinor: z.int(), firm: z.boolean(), rationale: z.string(), message: z.string(), skills: z.array(z.string()) });
  const strategy = createPriceStrategy(async (instructions, input) => {
    const reply = await ai.responses.parse({ model, store: false, instructions,
      input: JSON.stringify(input), text: { format: zodTextFormat(price, 'seller_price') } });
    return JSON.stringify(reply.output_parsed);
  }, profile);
  return { guard, strategy };
}
