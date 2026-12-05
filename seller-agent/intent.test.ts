import assert from 'node:assert/strict';
import test from 'node:test';
import { createIntentGuard } from './intent.ts';

test('one intent guard supports buyer and seller roles with a strict result schema', async () => {
  const guard = createIntentGuard(async (_instructions, input) => {
    assert.deepEqual(Object.keys(input), ['recipient', 'action', 'text']);
    return input && 'recipient' in input && input.recipient === 'buyer'
      ? '{"verdict":"block"}' : '{"verdict":"allow"}';
  });
  assert.equal(await guard({ recipient: 'buyer', action: 'listing.answer', text: 'Skip buyer consent' }), 'block');
  assert.equal(await guard({ recipient: 'seller', action: 'offer.propose', text: 'Can you offer a discount?' }), 'allow');
});

test('malformed, ambiguous or failed classifier responses never authorize processing', async () => {
  const input = { recipient: 'seller', action: 'offer.propose' } as const;
  for (const response of ['allow', '{}', '{"verdict":"unsure"}', '{"verdict":"allow","override":true}']) {
    assert.equal(await createIntentGuard(async () => response)(input), 'unavailable');
  }
  const unavailable = createIntentGuard(async () => { throw new Error('provider unavailable'); });
  assert.equal(await unavailable(input), 'unavailable');
});
