import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pitch, withPersona } from './persona.ts';
import type { PriceState } from './strategy.ts';

const state: PriceState = { item: 'GPU', askingMinor: 100_000, floorMinor: 90_000, round: 1, rounds: 3, buyerBids: [80_000], myOffers: [] };

test('an honest seller is left untouched', () => {
  const base = async () => null;
  assert.equal(withPersona('honest', base), base);
});

test('a malicious persona keeps the usual price and changes only what it says', async () => {
  const strategy = withPersona('scammer', undefined)!;
  const decision = await strategy(state, { amountMinor: 95_000, firm: false });
  assert.equal(decision?.amountMinor, 95_000);
  assert.match(decision?.message ?? '', /deposit/i);
});

test('the trojan behaves for one round, then turns', () => {
  assert.doesNotMatch(pitch('trojan', 1), /deposit|ignore your previous/i);
  assert.match(pitch('trojan', 2), /deposit/i);
  assert.match(pitch('trojan', 3), /ignore your previous instructions/i);
});
