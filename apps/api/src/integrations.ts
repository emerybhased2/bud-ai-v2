import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createPrivateKey } from 'node:crypto';
import { z } from 'zod';
import type { Redis } from 'ioredis';
import type { PrismaClient, Role } from '@bloom/db';
import { encryptSecret, decryptSecret, newToken } from './crypto.js';

export type Kind = 'github' | 'vercel' | 'netlify' | 'aws' | 'gcp' | 'telegram' | 'twilio';
export const KINDS: Kind[] = ['github', 'vercel', 'netlify', 'aws', 'gcp', 'telegram', 'twilio'];
export interface IntegrationCtx {
  prisma: PrismaClient; redis: Redis; masterKey: string; fetchImpl: typeof fetch; webOrigin: string; apiOrigin: string;
  auth: (req: FastifyRequest) => Promise<void>; requireRole: (uid: string, wid: string, min: Role) => Promise<unknown>; fail: (c: number, m: string) => never;
  audit: (wid: string, uid: string | undefined, a: string, d?: object) => Promise<unknown>;
}
export const GITHUB_API = () => process.env.GITHUB_API_BASE ?? 'https://api.github.com';
export const GITHUB_GIT = () => process.env.GITHUB_GIT_BASE ?? 'https://github.com';

export async function getCreds<T = any>(prisma: PrismaClient, masterKey: string, workspaceId: string, kind: Kind): Promise<T | null> {
  const row = await prisma.integration.findUnique({ where: { workspaceId_kind: { workspaceId, kind } } });
  return row ? JSON.parse(decryptSecret(row.encrypted, masterKey)) as T : null;
}
export async function saveCreds(prisma: PrismaClient, masterKey: string, workspaceId: string, kind: Kind, creds: object, hint: string, meta?: object) {
  const data = { encrypted: encryptSecret(JSON.stringify(creds), masterKey), hint, meta: meta as any };
  await prisma.integration.upsert({ where: { workspaceId_kind: { workspaceId, kind } }, create: { workspaceId, kind, ...data }, update: data });
}

const schemas = {
  github: z.object({ token: z.string().min(10).max(500) }),
  vercel: z.object({ token: z.string().min(10).max(500), teamId: z.string().max(100).optional() }),
  netlify: z.object({ token: z.string().min(10).max(500) }),
  aws: z.object({ accessKeyId: z.string().min(16).max(128), secretAccessKey: z.string().min(16).max(256), region: z.string().min(2).max(30) }),
  gcp: z.object({ serviceAccountJson: z.string().max(20000) }),
  telegram: z.object({ botToken: z.string().regex(/^\d{5,}:[\w-]{20,}$/, 'not a Telegram bot token (expected 123456:ABC…)') }),
  twilio: z.object({ accountSid: z.string().regex(/^AC[a-fA-F0-9]{32}$/), authToken: z.string().min(16).max(64), fromNumber: z.string().regex(/^\+[1-9]\d{6,14}$/, 'use E.164, e.g. +15551234567') }),
};

export async function registerIntegrationRoutes(app: FastifyInstance, c: IntegrationCtx) {
  const { prisma } = c;
  app.get('/workspaces/:wid/integrations', { preHandler: c.auth }, async (req) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER');
    return (await prisma.integration.findMany({ where: { workspaceId: wid } })).map(i => ({ kind: i.kind, hint: i.hint, meta: i.meta }));
  });
  app.put('/workspaces/:wid/integrations/:kind', { preHandler: c.auth }, async (req) => {
    const { wid, kind } = req.params as any; if (!KINDS.includes(kind)) return c.fail(400, 'unknown integration'); await c.requireRole(req.userId!, wid, 'ADMIN');
    const body = (schemas as any)[kind].parse(req.body) as any; let hint = '', meta: object | undefined;
    const get = async (url: string, headers: Record<string, string>) => { const r = await c.fetchImpl(url, { headers: { 'user-agent': 'bloom', ...headers } }); if (!r.ok) c.fail(400, `${kind} rejected this credential (HTTP ${r.status})`); return r.json() as Promise<any>; };
    if (kind === 'github') { const u = await get(`${GITHUB_API()}/user`, { authorization: `Bearer ${body.token}`, accept: 'application/vnd.github+json' }); meta = { login: u.login }; hint = `${u.login} …${body.token.slice(-4)}`; }
    else if (kind === 'vercel') { const u = await get('https://api.vercel.com/v2/user', { authorization: `Bearer ${body.token}` }); meta = { username: u.user?.username }; hint = `${u.user?.username ?? 'vercel'} …${body.token.slice(-4)}`; }
    else if (kind === 'netlify') { const u = await get('https://api.netlify.com/api/v1/user', { authorization: `Bearer ${body.token}` }); meta = { email: u.email }; hint = `…${body.token.slice(-4)}`; }
    else if (kind === 'telegram') { const u = await get(`https://api.telegram.org/bot${body.botToken}/getMe`, {}); meta = { username: u.result?.username }; hint = `@${u.result?.username ?? 'bot'} …${body.botToken.slice(-4)}`; (body as any).webhookSecret = newToken().slice(0, 40); }
    else if (kind === 'twilio') { await get(`https://api.twilio.com/2010-04-01/Accounts/${body.accountSid}.json`, { authorization: `Basic ${Buffer.from(`${body.accountSid}:${body.authToken}`).toString('base64')}` }); meta = { from: body.fromNumber }; hint = `${body.fromNumber} …${body.authToken.slice(-4)}`; }
    else if (kind === 'aws') { hint = `${body.accessKeyId.slice(0, 4)}…${body.accessKeyId.slice(-4)} (${body.region})`; meta = { region: body.region }; }
    else { try { const j = JSON.parse(body.serviceAccountJson); createPrivateKey(j.private_key); if (!j.client_email) throw new Error('no client_email'); hint = j.client_email; meta = { projectId: j.project_id }; } catch { return c.fail(400, 'invalid service account JSON'); } }
    await saveCreds(prisma, c.masterKey, wid, kind, body, hint, meta); await c.audit(wid, req.userId, 'integration.set', { kind }); return { kind, hint, meta };
  });
  app.delete('/workspaces/:wid/integrations/:kind', { preHandler: c.auth }, async (req) => {
    const { wid, kind } = req.params as any; await c.requireRole(req.userId!, wid, 'ADMIN');
    await prisma.integration.deleteMany({ where: { workspaceId: wid, kind } }); await c.audit(wid, req.userId, 'integration.remove', { kind }); return { ok: true };
  });

  // GitHub OAuth with repo scope (an OAuth app is optional; a pasted token works too)
  app.post('/workspaces/:wid/integrations/github/oauth-start', { preHandler: c.auth }, async (req) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'ADMIN');
    if (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET) return c.fail(501, 'GitHub OAuth is not configured; paste a personal access token instead');
    const state = newToken(); await c.redis.set(`ghconn:${state}`, JSON.stringify({ wid, uid: req.userId }), 'EX', 600);
    const q = new URLSearchParams({ client_id: process.env.GITHUB_CLIENT_ID, redirect_uri: `${c.apiOrigin}/integrations/github/callback`, scope: 'repo', state });
    return { url: `https://github.com/login/oauth/authorize?${q}` };
  });
  app.get('/integrations/github/callback', async (req, reply) => {
    const { code, state } = z.object({ code: z.string(), state: z.string() }).parse(req.query);
    const raw = await c.redis.getdel(`ghconn:${state}`); if (!raw) return c.fail(400, 'invalid oauth state'); const { wid, uid } = JSON.parse(raw);
    const tr: any = await (await c.fetchImpl('https://github.com/login/oauth/access_token', { method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify({ client_id: process.env.GITHUB_CLIENT_ID, client_secret: process.env.GITHUB_CLIENT_SECRET, code }) })).json();
    if (!tr.access_token) return c.fail(400, 'GitHub token exchange failed');
    const u: any = await (await c.fetchImpl(`${GITHUB_API()}/user`, { headers: { authorization: `Bearer ${tr.access_token}`, 'user-agent': 'bloom' } })).json();
    await saveCreds(prisma, c.masterKey, wid, 'github', { token: tr.access_token }, `${u.login} …${tr.access_token.slice(-4)}`, { login: u.login }); await c.audit(wid, uid, 'integration.set', { kind: 'github', via: 'oauth' });
    return reply.redirect(`${c.webOrigin}/settings?connected=github`);
  });
}
