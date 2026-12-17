import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createHmac } from 'node:crypto';
import { PrismaClient } from '@bloom/db';
import { buildApp } from './app.js';
import { ConsoleMailer } from './mailer.js';

process.env.NODE_ENV = 'test';
const prisma = new PrismaClient(); const sfx = Date.now(); const mailer = new ConsoleMailer();
const fetchLog: { url: string; init?: any }[] = [];
const fakeFetch = (async (url: any, init: any) => {
  fetchLog.push({ url: String(url), init }); const u = String(url);
  if (u.includes('github.com/login/oauth/access_token')) return Response.json({ access_token: 'gho_x' });
  if (u === 'https://api.github.com/user') return Response.json({ id: 4242 + sfx % 1000, login: `octo${sfx}`, name: 'Octo Cat', avatar_url: 'https://a/x.png' });
  if (u.endsWith('/user/emails')) return Response.json([{ email: `octo${sfx}@gh.dev`, primary: true, verified: true }]);
  if (u.includes('api.stripe.com/v1/checkout/sessions')) return Response.json({ url: 'https://checkout.stripe.test/s/1' });
  return new Response('{}', { status: 404 });
}) as typeof fetch;
let app: Awaited<ReturnType<typeof buildApp>>;
const env0 = { ...process.env };
beforeAll(async () => {
  Object.assign(process.env, { GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'csec', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test', STRIPE_PRICE_PRO: 'price_pro', STRIPE_PRICE_TEAM: 'price_team' });
  app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', mailer, fetchImpl: fakeFetch, queueName: `q-${Math.random()}`, inlineWorker: false, webOrigin: 'http://web.test', apiOrigin: 'http://api.test', rateLimitMax: 1000 });
});
afterAll(async () => { process.env = env0; await prisma.user.deleteMany({ where: { OR: [{ email: { endsWith: `${sfx}@a.dev` } }, { email: { endsWith: `${sfx}@gh.dev` } }] } }); await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await app.close(); await prisma.$disconnect(); });
const call = (method: string, url: string, token?: string, payload?: any, headers: any = {}) => app.inject({ method: method as any, url, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, payload });
const reg = async (n: string) => (await call('POST', '/auth/register', undefined, { email: `${n}${sfx}@a.dev`, password: 'password123', name: `${n}${sfx}` })).json();
const lastToken = () => /token=([\w-]+)/.exec(mailer.outbox.at(-1)!.text)![1];

describe('password reset + email verification', () => {
  it('reset flow: no enumeration, single-use, kills sessions', async () => {
    const u = await reg('rs'); mailer.outbox.length = 0;
    const missing = await call('POST', '/auth/forgot', undefined, { email: `nobody${sfx}@a.dev` }); expect(missing.json()).toEqual({ ok: true }); expect(mailer.outbox).toHaveLength(0);
    expect((await call('POST', '/auth/forgot', undefined, { email: `rs${sfx}@a.dev` })).json()).toEqual({ ok: true });
    expect(mailer.outbox).toHaveLength(1); const tok = lastToken();
    expect((await call('POST', '/auth/reset', undefined, { token: 'x'.repeat(20), password: 'newpassword1' })).statusCode).toBe(400);
    expect((await call('POST', '/auth/reset', undefined, { token: tok, password: 'newpassword1' })).statusCode).toBe(200);
    expect((await call('POST', '/auth/reset', undefined, { token: tok, password: 'another-pass1' })).statusCode).toBe(400); // single use
    expect((await call('GET', '/me', u.token)).statusCode).toBe(401); // old session revoked
    expect((await call('POST', '/auth/login', undefined, { email: `rs${sfx}@a.dev`, password: 'password123' })).statusCode).toBe(401);
    expect((await call('POST', '/auth/login', undefined, { email: `rs${sfx}@a.dev`, password: 'newpassword1' })).statusCode).toBe(200);
  });
  it('verification email is sent on register and verifies', async () => {
    mailer.outbox.length = 0; const u = await reg('vf'); await new Promise(r => setTimeout(r, 100));
    expect((await call('GET', '/me', u.token)).json().emailVerified).toBe(false);
    expect(mailer.outbox.at(-1)!.subject).toContain('Verify'); const tok = lastToken();
    expect((await call('POST', '/auth/verify', undefined, { token: tok })).statusCode).toBe(200);
    expect((await call('GET', '/me', u.token)).json().emailVerified).toBe(true);
  });
});

describe('GitHub OAuth', () => {
  it('redirects with state, signs up on callback, rejects bad/reused state, links by email', async () => {
    const r = await call('GET', '/auth/github'); expect(r.statusCode).toBe(302);
    const loc = new URL(r.headers.location as string); expect(loc.host).toBe('github.com'); expect(loc.searchParams.get('client_id')).toBe('cid'); const state = loc.searchParams.get('state')!;
    expect((await call('GET', `/auth/github/callback?code=abc&state=bogus`)).statusCode).toBe(400);
    const cb = await call('GET', `/auth/github/callback?code=abc&state=${state}`); expect(cb.statusCode).toBe(302);
    const dest = cb.headers.location as string; expect(dest).toMatch(/^http:\/\/web\.test\/auth\/callback#token=/);
    const token = dest.split('token=')[1]; const me = (await call('GET', '/me', token)).json(); expect(me.email).toBe(`octo${sfx}@gh.dev`); expect(me.emailVerified).toBe(true); expect(me.workspaces[0].role).toBe('OWNER');
    expect((await call('GET', `/auth/github/callback?code=abc&state=${state}`)).statusCode).toBe(400); // state is one-time
    const s2 = new URL((await call('GET', '/auth/github')).headers.location as string).searchParams.get('state')!;
    const again = await call('GET', `/auth/github/callback?code=abc&state=${s2}`); expect(again.statusCode).toBe(302);
    expect(await prisma.user.count({ where: { email: `octo${sfx}@gh.dev` } })).toBe(1); // same account, not duplicated
    expect(fetchLog.some(f => f.url.includes('access_token'))).toBe(true);
  });
});

describe('profile + workspaces + plans', () => {
  it('updates profile, changes password (keeps current session only)', async () => {
    const u = await reg('pf'); const l = (await call('POST', '/auth/login', undefined, { email: `pf${sfx}@a.dev`, password: 'password123' })).json();
    expect((await call('PATCH', '/me', u.token, { name: 'New Name', preferences: { theme: 'dark' } })).json()).toMatchObject({ name: 'New Name', preferences: { theme: 'dark' } });
    expect((await call('POST', '/me/password', u.token, { current: 'wrong-pass', next: 'brand-new-pw1' })).statusCode).toBe(403);
    expect((await call('POST', '/me/password', u.token, { current: 'password123', next: 'brand-new-pw1' })).statusCode).toBe(200);
    expect((await call('GET', '/me', u.token)).statusCode).toBe(200); expect((await call('GET', '/me', l.token)).statusCode).toBe(401);
  });
  it('workspace CRUD, members, last-owner protection', async () => {
    const a = await reg('wa'); const b = await reg('wb');
    const w = (await call('POST', '/workspaces', a.token, { name: `Team ${sfx}` })).json();
    expect((await call('PATCH', `/workspaces/${w.id}`, a.token, { name: `Renamed ${sfx}` })).statusCode).toBe(200);
    expect((await call('PATCH', `/workspaces/${w.id}`, b.token, { name: 'hax' })).statusCode).toBe(404);
    // free plan: 1 member max
    expect((await call('POST', `/workspaces/${w.id}/members`, a.token, { email: `wb${sfx}@a.dev`, role: 'MEMBER' })).statusCode).toBe(402);
    await prisma.workspace.update({ where: { id: w.id }, data: { plan: 'pro' } });
    expect((await call('POST', `/workspaces/${w.id}/members`, a.token, { email: `wb${sfx}@a.dev`, role: 'MEMBER' })).statusCode).toBe(200);
    expect((await call('GET', `/workspaces/${w.id}/members`, b.token)).json()).toHaveLength(2);
    const me = (await call('GET', '/me', a.token)).json();
    expect((await call('DELETE', `/workspaces/${w.id}/members/${me.id}`, a.token)).statusCode).toBe(400); // only owner
    expect((await call('DELETE', `/workspaces/${w.id}/members/${me.id}`, b.token)).statusCode).toBe(403); // member can't remove owner
    const bid = (await call('GET', '/me', b.token)).json().id;
    expect((await call('DELETE', `/workspaces/${w.id}/members/${bid}`, b.token)).statusCode).toBe(200); // leave
  });
  it('enforces free-plan project limit and reports usage', async () => {
    const a = await reg('pl');
    for (let i = 0; i < 3; i++) expect((await call('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: `p${i}` })).statusCode).toBe(201);
    const over = await call('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'p4' }); expect(over.statusCode).toBe(402); expect(over.json().error).toContain('plan limit');
    const u = (await call('GET', `/workspaces/${a.workspaceId}/usage`, a.token)).json(); expect(u.plan.id).toBe('free'); expect(u.projects).toBe(3);
  });
  it('provider baseUrl blocks SSRF targets', async () => {
    const a = await reg('ssrf'); const put = (baseUrl: string) => call('PUT', `/workspaces/${a.workspaceId}/provider-keys/openai`, a.token, { apiKey: 'sk-12345678abcd', baseUrl });
    expect((await put('http://169.254.169.254/latest')).statusCode).toBe(400); expect((await put('http://localhost:11434')).statusCode).toBe(400);
    expect((await put('http://example.com')).statusCode).toBe(400); expect((await put('https://openrouter.ai/api')).statusCode).toBe(200);
    expect((await call('GET', `/workspaces/${a.workspaceId}/provider-keys`, a.token)).json()[0].baseUrl).toBe('https://openrouter.ai/api');
  });
});

describe('Stripe billing', () => {
  const sign = (body: string, t = Math.floor(Date.now() / 1000), secret = 'whsec_test') => `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}`;
  const hook = (ev: any, sig?: string) => { const body = JSON.stringify(ev); return call('POST', '/webhooks/stripe', undefined, body, { 'content-type': 'application/json', 'stripe-signature': sig ?? sign(body) }); };
  it('creates checkout (owner only) and processes signed, idempotent webhooks', async () => {
    const a = await reg('st'); const m = await reg('sm');
    const co = await call('POST', `/workspaces/${a.workspaceId}/billing/checkout`, a.token, { plan: 'pro' }); expect(co.json().url).toContain('checkout.stripe.test');
    const sent = fetchLog.findLast(f => f.url.includes('checkout/sessions'))!; expect(String(sent.init.body)).toContain('price_pro'); expect(String(sent.init.body)).toContain(`client_reference_id=${a.workspaceId}`); expect(sent.init.headers.authorization).toBe('Bearer sk_test_x');
    expect((await call('POST', `/workspaces/${a.workspaceId}/billing/checkout`, m.token, { plan: 'pro' })).statusCode).toBe(404);
    const e1 = { id: `evt_${sfx}_1`, type: 'checkout.session.completed', data: { object: { client_reference_id: a.workspaceId, customer: 'cus_1', subscription: 'sub_1' } } };
    expect((await hook(e1, 't=1,v1=deadbeef')).statusCode).toBe(400); // bad signature
    const old = JSON.stringify(e1); expect((await hook(e1, sign(old, 1000))).statusCode).toBe(400); // stale timestamp
    expect((await hook(e1)).statusCode).toBe(200);
    expect((await hook({ id: `evt_${sfx}_2`, type: 'customer.subscription.updated', data: { object: { id: 'sub_1', customer: 'cus_1', status: 'active', metadata: { workspaceId: a.workspaceId }, items: { data: [{ price: { id: 'price_pro' } }] } } } })).statusCode).toBe(200);
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } })).plan).toBe('pro');
    const inv = { id: `evt_${sfx}_3`, type: 'invoice.paid', data: { object: { customer: 'cus_1' } } };
    await hook(inv); await hook(inv); // replay must not double-grant
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } })).credits).toBe(1000 + 20000);
    await hook({ id: `evt_${sfx}_4`, type: 'customer.subscription.deleted', data: { object: { id: 'sub_1' } } });
    expect((await prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } })).plan).toBe('free');
  });
});
