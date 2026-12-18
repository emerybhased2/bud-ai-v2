import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Redis } from 'ioredis';
import type { PrismaClient, Role } from '@bloom/db';
import { hashPassword, verifyPassword, newToken, sha256 } from './crypto.js';
import type { Mailer } from './mailer.js';
import { PLANS, planOf, priceFor, planForPrice } from './plans.js';

export interface AccountCtx {
  prisma: PrismaClient; redis: Redis; mailer: Mailer; fetchImpl: typeof fetch; webOrigin: string; apiOrigin: string;
  auth: (req: FastifyRequest) => Promise<void>; requireRole: (userId: string, wid: string, min: Role) => Promise<{ role: Role }>;
  fail: (code: number, msg: string) => never; newSession: (userId: string) => Promise<string>;
  audit: (wid: string, uid: string | undefined, action: string, detail?: object) => Promise<unknown>;
}
const pw = z.string().min(8).max(200);

export async function registerAccountRoutes(app: FastifyInstance, c: AccountCtx) {
  const { prisma, redis, fail } = c;
  // keep raw body for Stripe signature verification
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body: Buffer, done) => {
    (req as any).rawBody = body; if (!body.length) return done(null, undefined);
    try { done(null, JSON.parse(body.toString('utf8'))); } catch (e: any) { e.statusCode = 400; done(e, undefined); }
  });

  async function issueToken(userId: string, kind: 'reset' | 'verify', ttlMs: number) {
    const token = newToken(); await prisma.emailToken.create({ data: { userId, kind, tokenHash: sha256(token), expiresAt: new Date(Date.now() + ttlMs) } }); return token;
  }
  async function consume(token: string, kind: 'reset' | 'verify') {
    const t = await prisma.emailToken.findUnique({ where: { tokenHash: sha256(token) } });
    if (!t || t.kind !== kind || t.usedAt || t.expiresAt < new Date()) return fail(400, 'invalid or expired token');
    await prisma.emailToken.update({ where: { id: t.id }, data: { usedAt: new Date() } }); return t.userId;
  }
  const sendVerify = async (userId: string, email: string) => c.mailer.send({ to: email, subject: 'Verify your Bloom email', text: `Verify your email: ${c.webOrigin}/verify?token=${await issueToken(userId, 'verify', 7 * 864e5)}` });
  (app as any).sendVerifyEmail = sendVerify;

  // ---- password reset + email verification
  app.post('/auth/forgot', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
    const { email } = z.object({ email: z.string().email().toLowerCase() }).parse(req.body);
    const u = await prisma.user.findUnique({ where: { email } });
    if (u) await c.mailer.send({ to: email, subject: 'Reset your Bloom password', text: `Reset your password (valid 1 hour): ${c.webOrigin}/reset?token=${await issueToken(u.id, 'reset', 3600_000)}` });
    return { ok: true }; // identical response whether or not the account exists
  });
  app.post('/auth/reset', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = z.object({ token: z.string().min(10), password: pw }).parse(req.body);
    const userId = await consume(b.token, 'reset');
    await prisma.$transaction([prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(b.password) } }), prisma.session.deleteMany({ where: { userId } })]);
    return { ok: true };
  });
  app.post('/auth/verify', async (req) => {
    const { token } = z.object({ token: z.string().min(10) }).parse(req.body);
    const userId = await consume(token, 'verify'); await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } }); return { ok: true };
  });
  app.post('/auth/resend-verification', { preHandler: c.auth, config: { rateLimit: { max: 3, timeWindow: '1 minute' } } }, async (req) => {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: req.userId } }); if (!u.emailVerifiedAt) await sendVerify(u.id, u.email); return { ok: true };
  });

  // ---- GitHub OAuth (sign in / sign up)
  app.get('/auth/github', async (_req, reply) => {
    if (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET) return fail(501, 'GitHub OAuth is not configured (set GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET)');
    const state = newToken(); await redis.set(`oauth:${state}`, '1', 'EX', 600);
    const q = new URLSearchParams({ client_id: process.env.GITHUB_CLIENT_ID, redirect_uri: `${c.apiOrigin}/auth/github/callback`, scope: 'read:user user:email', state });
    return reply.redirect(`https://github.com/login/oauth/authorize?${q}`);
  });
  app.get('/auth/github/callback', async (req, reply) => {
    const { code, state } = z.object({ code: z.string(), state: z.string() }).parse(req.query);
    if (!(await redis.getdel(`oauth:${state}`))) return fail(400, 'invalid oauth state');
    const tr: any = await (await c.fetchImpl('https://github.com/login/oauth/access_token', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ client_id: process.env.GITHUB_CLIENT_ID, client_secret: process.env.GITHUB_CLIENT_SECRET, code, redirect_uri: `${c.apiOrigin}/auth/github/callback` }) })).json();
    if (!tr.access_token) return fail(400, 'GitHub token exchange failed');
    const gh = { authorization: `Bearer ${tr.access_token}`, accept: 'application/vnd.github+json', 'user-agent': 'bloom' };
    const profile: any = await (await c.fetchImpl('https://api.github.com/user', { headers: gh })).json();
    const emails: any[] = await (await c.fetchImpl('https://api.github.com/user/emails', { headers: gh })).json().catch(() => []);
    const verified = emails.find(e => e.primary && e.verified)?.email as string | undefined;
    if (!verified) return fail(400, 'GitHub account has no verified primary email');
    let user = await prisma.user.findUnique({ where: { githubId: String(profile.id) } }) ?? await prisma.user.findUnique({ where: { email: verified.toLowerCase() } });
    if (user) { if (!user.githubId) user = await prisma.user.update({ where: { id: user.id }, data: { githubId: String(profile.id), emailVerifiedAt: user.emailVerifiedAt ?? new Date() } }); }
    else user = await prisma.user.create({ data: { email: verified.toLowerCase(), name: profile.name ?? profile.login, avatarUrl: profile.avatar_url, githubId: String(profile.id), emailVerifiedAt: new Date(), passwordHash: 'oauth-only$' + newToken(),
      memberships: { create: { role: 'OWNER', workspace: { create: { name: `${profile.login}'s workspace` } } } } } });
    return reply.redirect(`${c.webOrigin}/auth/callback#token=${await c.newSession(user.id)}`);
  });

  // ---- Google OAuth (sign in / sign up). Requires a verified Google email; links to an existing account by email.
  app.get('/auth/google', async (_req, reply) => {
    if (!process.env.GOOGLE_CLIENT_ID || !process.env.GOOGLE_CLIENT_SECRET) return fail(501, 'Google OAuth is not configured (set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET)');
    const state = newToken(); await redis.set(`oauth:g:${state}`, '1', 'EX', 600);
    const q = new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: `${c.apiOrigin}/auth/google/callback`, response_type: 'code', scope: 'openid email profile', state, prompt: 'select_account' });
    return reply.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${q}`);
  });
  app.get('/auth/google/callback', async (req, reply) => {
    const { code, state } = z.object({ code: z.string(), state: z.string() }).parse(req.query);
    if (!(await redis.getdel(`oauth:g:${state}`))) return fail(400, 'invalid oauth state');
    const tr: any = await (await c.fetchImpl('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!, redirect_uri: `${c.apiOrigin}/auth/google/callback`, grant_type: 'authorization_code' }) })).json();
    if (!tr.access_token) return fail(400, 'Google token exchange failed');
    const info: any = await (await c.fetchImpl('https://openidconnect.googleapis.com/v1/userinfo', { headers: { authorization: `Bearer ${tr.access_token}` } })).json();
    if (!info.sub || !info.email || info.email_verified !== true) return fail(400, 'Google account has no verified email');
    const email = String(info.email).toLowerCase();
    let user = await prisma.user.findUnique({ where: { googleId: String(info.sub) } }) ?? await prisma.user.findUnique({ where: { email } });
    if (user) { if (!user.googleId) user = await prisma.user.update({ where: { id: user.id }, data: { googleId: String(info.sub), emailVerifiedAt: user.emailVerifiedAt ?? new Date() } }); }
    else user = await prisma.user.create({ data: { email, name: info.name ?? email.split('@')[0], avatarUrl: info.picture, googleId: String(info.sub), emailVerifiedAt: new Date(), passwordHash: 'oauth-only$' + newToken(),
      memberships: { create: { role: 'OWNER', workspace: { create: { name: `${info.name ?? email.split('@')[0]}'s workspace` } } } } } });
    return reply.redirect(`${c.webOrigin}/auth/callback#token=${await c.newSession(user.id)}`);
  });

  // ---- profile
  app.patch('/me', { preHandler: c.auth }, async (req) => {
    const b = z.object({ name: z.string().max(100).optional(), avatarUrl: z.string().url().max(500).nullable().optional(), preferences: z.record(z.unknown()).optional() }).parse(req.body);
    const u = await prisma.user.update({ where: { id: req.userId }, data: b as any }); return { id: u.id, email: u.email, name: u.name, avatarUrl: u.avatarUrl, preferences: u.preferences, emailVerified: !!u.emailVerifiedAt };
  });
  app.post('/me/password', { preHandler: c.auth, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const b = z.object({ current: z.string(), next: pw }).parse(req.body);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: req.userId } });
    if (!(await verifyPassword(b.current, u.passwordHash))) return fail(403, 'current password is incorrect');
    const keep = sha256(req.headers.authorization!.slice(7));
    await prisma.$transaction([prisma.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(b.next) } }), prisma.session.deleteMany({ where: { userId: u.id, NOT: { tokenHash: keep } } })]);
    return { ok: true };
  });

  // ---- workspace management
  app.post('/workspaces', { preHandler: c.auth }, async (req, reply) => {
    const { name } = z.object({ name: z.string().min(1).max(100) }).parse(req.body);
    const w = await prisma.workspace.create({ data: { name, memberships: { create: { userId: req.userId!, role: 'OWNER' } } } }); return reply.code(201).send({ id: w.id, name: w.name });
  });
  app.patch('/workspaces/:wid', { preHandler: c.auth }, async (req) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'ADMIN');
    const { name } = z.object({ name: z.string().min(1).max(100) }).parse(req.body); await prisma.workspace.update({ where: { id: wid }, data: { name } }); await c.audit(wid, req.userId, 'workspace.rename', { name }); return { ok: true };
  });
  app.delete('/workspaces/:wid', { preHandler: c.auth }, async (req) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'OWNER');
    const mine = await prisma.membership.count({ where: { userId: req.userId } }); if (mine <= 1) return fail(400, 'you cannot delete your only workspace');
    await prisma.workspace.delete({ where: { id: wid } }); return { ok: true };
  });
  app.get('/workspaces/:wid/members', { preHandler: c.auth }, async (req) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'VIEWER');
    return (await prisma.membership.findMany({ where: { workspaceId: wid }, include: { user: true } })).map(m => ({ userId: m.userId, email: m.user.email, name: m.user.name, role: m.role }));
  });
  app.delete('/workspaces/:wid/members/:uid', { preHandler: c.auth }, async (req) => {
    const { wid, uid } = req.params as any; const self = uid === req.userId;
    const me = await c.requireRole(req.userId!, wid, self ? 'VIEWER' : 'ADMIN');
    const target = await prisma.membership.findUnique({ where: { userId_workspaceId: { userId: uid, workspaceId: wid } } }); if (!target) return fail(404, 'not found');
    if (target.role === 'OWNER') { if (me.role !== 'OWNER') return fail(403, 'only an owner can remove an owner'); if ((await prisma.membership.count({ where: { workspaceId: wid, role: 'OWNER' } })) <= 1) return fail(400, 'a workspace needs at least one owner'); }
    await prisma.membership.delete({ where: { userId_workspaceId: { userId: uid, workspaceId: wid } } }); await c.audit(wid, req.userId, 'member.remove', { uid }); return { ok: true };
  });

  // ---- usage + plan
  app.get('/workspaces/:wid/usage', { preHandler: c.auth }, async (req) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'VIEWER');
    const w = await prisma.workspace.findUniqueOrThrow({ where: { id: wid } }); const since = new Date(Date.now() - 30 * 864e5);
    const rows = await prisma.usageRecord.findMany({ where: { workspaceId: wid, createdAt: { gte: since } } });
    const byModel: Record<string, { inputTokens: number; outputTokens: number; runs: number }> = {};
    for (const r of rows) { const m = (byModel[`${r.provider}/${r.model}`] ??= { inputTokens: 0, outputTokens: 0, runs: 0 }); m.inputTokens += r.inputTokens; m.outputTokens += r.outputTokens; m.runs++; }
    return { plan: planOf(w.plan), credits: w.credits, projects: await prisma.project.count({ where: { workspaceId: wid } }), last30Days: byModel };
  });

  // ---- Stripe billing
  const stripe = (path: string, body: URLSearchParams) => c.fetchImpl(`https://api.stripe.com/v1${path}`, { method: 'POST', headers: { authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`, 'content-type': 'application/x-www-form-urlencoded' }, body });
  app.post('/workspaces/:wid/billing/checkout', { preHandler: c.auth }, async (req) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'OWNER');
    const { plan } = z.object({ plan: z.enum(['pro', 'team']) }).parse(req.body);
    if (!process.env.STRIPE_SECRET_KEY || !priceFor(plan)) return fail(501, `Stripe is not configured (set STRIPE_SECRET_KEY and STRIPE_PRICE_${plan.toUpperCase()})`);
    const w = await prisma.workspace.findUniqueOrThrow({ where: { id: wid } });
    const form = new URLSearchParams({ mode: 'subscription', 'line_items[0][price]': priceFor(plan)!, 'line_items[0][quantity]': '1', client_reference_id: wid, success_url: `${c.webOrigin}/dashboard?billing=success`, cancel_url: `${c.webOrigin}/dashboard?billing=cancelled`, 'subscription_data[metadata][workspaceId]': wid });
    if (w.stripeCustomerId) form.set('customer', w.stripeCustomerId);
    const r = await stripe('/checkout/sessions', form); const j: any = await r.json(); if (!r.ok) return fail(502, `Stripe error: ${j.error?.message ?? r.status}`); return { url: j.url };
  });
  app.post('/workspaces/:wid/billing/portal', { preHandler: c.auth }, async (req) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'OWNER');
    const w = await prisma.workspace.findUniqueOrThrow({ where: { id: wid } }); if (!w.stripeCustomerId || !process.env.STRIPE_SECRET_KEY) return fail(400, 'no billing account');
    const r = await stripe('/billing_portal/sessions', new URLSearchParams({ customer: w.stripeCustomerId, return_url: `${c.webOrigin}/dashboard` })); const j: any = await r.json(); return { url: j.url };
  });
  app.post('/webhooks/stripe', async (req, reply) => {
    const secret = process.env.STRIPE_WEBHOOK_SECRET; const raw: Buffer | undefined = (req as any).rawBody;
    if (!secret || !raw) return fail(501, 'webhook not configured');
    const sig = String(req.headers['stripe-signature'] ?? ''); const parts = Object.fromEntries(sig.split(',').map(p => p.split('=') as [string, string]));
    const expected = createHmac('sha256', secret).update(`${parts.t}.${raw.toString('utf8')}`).digest('hex');
    const ok = parts.v1 && parts.v1.length === expected.length && timingSafeEqual(Buffer.from(parts.v1), Buffer.from(expected)) && Math.abs(Date.now() / 1000 - Number(parts.t)) < 300;
    if (!ok) return fail(400, 'bad signature');
    const ev: any = req.body; const obj = ev.data?.object ?? {};
    if (await redis.set(`stripe:evt:${ev.id}`, '1', 'EX', 7 * 864e5, 'NX') === null) return reply.send({ ok: true, duplicate: true }); // idempotent
    if (ev.type === 'checkout.session.completed' && obj.client_reference_id) {
      await prisma.workspace.update({ where: { id: obj.client_reference_id }, data: { stripeCustomerId: obj.customer, stripeSubscriptionId: obj.subscription } }).catch(() => {});
    } else if (ev.type === 'customer.subscription.updated' || ev.type === 'customer.subscription.created') {
      const plan = planForPrice(obj.items?.data?.[0]?.price?.id); const active = ['active', 'trialing'].includes(obj.status);
      const w = await prisma.workspace.findFirst({ where: { OR: [{ stripeSubscriptionId: obj.id }, { id: obj.metadata?.workspaceId ?? '' }] } });
      if (w && plan && active) { await prisma.workspace.update({ where: { id: w.id }, data: { plan, stripeSubscriptionId: obj.id, stripeCustomerId: obj.customer } }); await c.audit(w.id, undefined, 'billing.plan', { plan }); }
      else if (w && !active) await prisma.workspace.update({ where: { id: w.id }, data: { plan: 'free' } });
    } else if (ev.type === 'customer.subscription.deleted') {
      await prisma.workspace.updateMany({ where: { stripeSubscriptionId: obj.id }, data: { plan: 'free', stripeSubscriptionId: null } });
    } else if (ev.type === 'invoice.paid') { // grant the plan's monthly credits on each paid invoice
      const w = await prisma.workspace.findFirst({ where: { stripeCustomerId: obj.customer } });
      if (w) await prisma.workspace.update({ where: { id: w.id }, data: { credits: { increment: PLANS[w.plan]?.monthlyCredits ?? 0 } } });
    }
    return { ok: true };
  });
}
