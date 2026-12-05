import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadProfile } from './profile.ts';
import { createPriceStrategy, priceBounds } from './strategy.ts';

const state = { item: 'Lamp', askingMinor: 13000, floorMinor: 10000, round: 2, rounds: 3, buyerBids: [10400, 11700], myOffers: [13000] };
const profile = loadProfile(new URL('../agents/seller/', import.meta.url));

test('the seller soul and skills load from Markdown', () => {
  assert.match(profile.soul, /seller's agent/);
  assert.deepEqual(profile.skills.map(skill => skill.name).sort(),
    ['close-the-deal', 'conditional-concession', 'protect-the-floor', 'value-first-pricing']);
  assert.ok(profile.skills.every(skill => skill.description && skill.body));
});

test('model prices are clamped to floor, asking and the buyer’s bid', async () => {
  const fallback = { amountMinor: 13000, firm: false };
  const reply = (amountMinor: number, firm = false) => createPriceStrategy(async () => JSON.stringify({ amountMinor, firm, rationale: 'r', skills: ['protect-the-floor', 'made-up'] }), profile);
  assert.deepEqual(priceBounds(state), { low: 11700, high: 13000 });
  assert.equal((await reply(5000)(state, fallback))?.amountMinor, 11700);
  assert.equal((await reply(99999)(state, fallback))?.amountMinor, 13000);
  assert.equal((await reply(9000)({ ...state, buyerBids: [8000] }, fallback))?.amountMinor, 10000);
  const last = await reply(12000)({ ...state, round: 3 }, fallback);
  assert.equal(last?.firm, true);
  assert.deepEqual(last?.skills, ['protect-the-floor']);
});

test('bad or missing model output falls back to the fixed rules', async () => {
  const fallback = { amountMinor: 13000, firm: false };
  assert.equal(await createPriceStrategy(async () => 'not json', profile)(state, fallback), null);
  assert.equal(await createPriceStrategy(async () => JSON.stringify({ amountMinor: 'x' }), profile)(state, fallback), null);
  assert.equal(await createPriceStrategy(async () => { throw new Error('down'); }, profile)(state, fallback), null);
  assert.equal(await createPriceStrategy(async () => '{}', { soul: '', skills: [] })(state, fallback), null);
});

test('the seller’s public message reaches the buyer but never states the floor', async () => {
  const fallback = { amountMinor: 13000, firm: false };
  const say = (message: unknown) => createPriceStrategy(async () => JSON.stringify({ amountMinor: 12500, firm: false, rationale: 'r', message, skills: [] }), profile);
  assert.equal((await say('Thanks for the offer, this one is brand new with warranty.')(state, fallback))?.message, 'Thanks for the offer, this one is brand new with warranty.');
  const floor = state.floorMinor / 100;
  for (const leak of [`I can't go below RM${floor}.`, `My lowest is RM ${floor.toFixed(2)}`, `floor ${floor.toLocaleString('en-US')}`])
    assert.equal((await say(leak)(state, fallback))?.message, '', leak);
  assert.equal((await say(undefined)(state, fallback))?.message, '');
});
