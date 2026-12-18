import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createCheckoutSession, verifyWebhook } from '../src/stripe.js';

const sign = (body, secret, t) => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
test('webhook signature verification', () => {
  const body = JSON.stringify({ type: 'checkout.session.completed' }); const now = Date.now(); const t = Math.floor(now / 1000);
  assert.equal(verifyWebhook(body, sign(body, 'whsec_x', t), 'whsec_x', { now }).type, 'checkout.session.completed');
  assert.throws(() => verifyWebhook(body, sign(body, 'other', t), 'whsec_x', { now }), /mismatch/);
  assert.throws(() => verifyWebhook(body + ' ', sign(body, 'whsec_x', t), 'whsec_x', { now }), /mismatch/);
  assert.throws(() => verifyWebhook(body, sign(body, 'whsec_x', t - 1000), 'whsec_x', { now }), /tolerance/);
  assert.throws(() => verifyWebhook(body, 'garbage', 'whsec_x', { now }), /malformed/);
});
test('checkout session request shape', async () => {
  let seen; const fetchImpl = async (url, init) => { seen = { url, init }; return new Response(JSON.stringify({ id: 'cs_1', url: 'https://checkout.stripe.com/c/1' }), { status: 200 }); };
  const s = await createCheckoutSession({ secretKey: 'sk_test_1', priceId: 'price_1', successUrl: 'https://a/ok', cancelUrl: 'https://a/no', fetchImpl });
  assert.equal(s.url, 'https://checkout.stripe.com/c/1'); assert.equal(seen.url, 'https://api.stripe.com/v1/checkout/sessions'); assert.equal(seen.init.headers.authorization, 'Bearer sk_test_1'); assert.equal(new URLSearchParams(seen.init.body).get('line_items[0][price]'), 'price_1');
  await assert.rejects(createCheckoutSession({ secretKey: 'k', priceId: 'p', successUrl: 'a', cancelUrl: 'b', fetchImpl: async () => new Response('{"error":{"message":"bad"}}', { status: 400 }) }), /bad/);
});
