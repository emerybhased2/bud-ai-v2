import { createHmac, timingSafeEqual } from 'node:crypto';

/** Create a Checkout Session. Returns { id, url }. `fetchImpl` is injectable for tests. */
export async function createCheckoutSession({ secretKey, priceId, successUrl, cancelUrl, mode = 'payment', quantity = 1, customerEmail, fetchImpl = fetch }) {
  if (!secretKey) throw new Error('STRIPE_SECRET_KEY is not set');
  const form = new URLSearchParams({ mode, 'line_items[0][price]': priceId, 'line_items[0][quantity]': String(quantity), success_url: successUrl, cancel_url: cancelUrl });
  if (customerEmail) form.set('customer_email', customerEmail);
  const r = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', { method: 'POST', headers: { authorization: `Bearer ${secretKey}`, 'content-type': 'application/x-www-form-urlencoded' }, body: form });
  const j = await r.json(); if (!r.ok) throw new Error(`Stripe error: ${j.error?.message ?? r.status}`); return { id: j.id, url: j.url };
}

/** Verify a Stripe-Signature header against the RAW request body. Returns the parsed event or throws. */
export function verifyWebhook(rawBody, signatureHeader, secret, { toleranceSeconds = 300, now = Date.now() } = {}) {
  if (!secret) throw new Error('STRIPE_WEBHOOK_SECRET is not set');
  const parts = Object.fromEntries(String(signatureHeader ?? '').split(',').map(kv => kv.split('=')).filter(p => p.length === 2));
  const t = Number(parts.t); const sigs = String(signatureHeader ?? '').split(',').filter(x => x.startsWith('v1=')).map(x => x.slice(3));
  if (!t || sigs.length === 0) throw new Error('malformed signature header');
  if (Math.abs(now / 1000 - t) > toleranceSeconds) throw new Error('timestamp outside tolerance');
  const expected = createHmac('sha256', secret).update(`${t}.${rawBody}`).digest();
  if (!sigs.some(s => { const b = Buffer.from(s, 'hex'); return b.length === expected.length && timingSafeEqual(b, expected); })) throw new Error('signature mismatch');
  return JSON.parse(rawBody);
}
