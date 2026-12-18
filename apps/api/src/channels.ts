import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { PrismaClient, Role } from '@bloom/db';
import { getCreds } from './integrations.js';
import { keys } from './runner.js';
import { createTask, type Notifier, type WorkerDeps } from './worker/engine.js';

/** Task 56: Telegram + SMS (Twilio). Messages from a LINKED chat/number start worker tasks; results and approval requests are sent back. */
interface Ctx {
  prisma: PrismaClient; redis: Redis; masterKey: string; fetchImpl: typeof fetch; apiOrigin: string; deps: () => WorkerDeps; queue: Queue; auth: (req: FastifyRequest) => Promise<void>;
  requireRole: (uid: string, wid: string, min: Role) => Promise<unknown>; fail: (c: number, m: string) => never; audit: (wid: string, uid: string | undefined, a: string, d?: object) => Promise<unknown>;
}
const DEFAULT_MODEL: Record<string, string> = { anthropic: 'claude-sonnet-4-5', openai: 'gpt-4.1', gemini: 'gemini-2.5-flash', opencode: 'big-pickle' };
const safeEq = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y); };
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const linkCode = () => Array.from(randomBytes(6), b => ALPHA[b % ALPHA.length]).join('');
/** Twilio request signature: base64(HMAC-SHA1(authToken, url + sorted(key+value)...)) */
export const twilioSignature = (authToken: string, url: string, params: Record<string, string>) => createHmac('sha1', authToken).update(url + Object.keys(params).sort().map(k => k + params[k]).join('')).digest('base64');

export function makeNotifier(c: Pick<Ctx, 'prisma' | 'redis' | 'masterKey' | 'fetchImpl'>): Notifier & { sendTo(kind: string, wid: string, externalId: string, text: string): Promise<boolean> } {
  async function sendTo(kind: string, wid: string, externalId: string, text: string) {
    try {
      if (kind === 'telegram') { const t = await getCreds<{ botToken: string }>(c.prisma, c.masterKey, wid, 'telegram'); if (!t) return false; const r = await c.fetchImpl(`https://api.telegram.org/bot${t.botToken}/sendMessage`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: externalId, text: text.slice(0, 4000) }) }); return r.ok; }
      if (kind === 'sms') { const t = await getCreds<{ accountSid: string; authToken: string; fromNumber: string }>(c.prisma, c.masterKey, wid, 'twilio'); if (!t) return false;
        const r = await c.fetchImpl(`https://api.twilio.com/2010-04-01/Accounts/${t.accountSid}/Messages.json`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ To: externalId, From: t.fromNumber, Body: text.slice(0, 1500) }) }); return r.ok; }
    } catch { /* delivery is best effort */ }
    return false;
  }
  const linksOf = (wid: string, uid: string | null | undefined, kind?: string) => c.prisma.channelLink.findMany({ where: { workspaceId: wid, ...(uid ? { userId: uid } : {}), ...(kind ? { kind } : {}) } });
  const kindOf = (source: string) => (source === 'telegram' ? 'telegram' : source === 'sms' ? 'sms' : undefined);
  return {
    sendTo,
    async send(wid, uid, text) { let ok = false; for (const l of await linksOf(wid, uid)) ok = (await sendTo(l.kind, wid, l.externalId, text)) || ok; return ok; },
    async taskDone(task, text) { const k = kindOf(task.source); if (!k) return; for (const l of await linksOf(task.workspaceId, task.userId, k)) await sendTo(l.kind, task.workspaceId, l.externalId, `${task.status === 'COMPLETED' ? '✅' : '⚠️'} ${task.title}\n\n${text}`); },
    async approvalNeeded(task, callId, reason) { const k = kindOf(task.source); if (!k) return; for (const l of await linksOf(task.workspaceId, task.userId, k)) { await c.redis.rpush(`chpend:${l.kind}:${l.externalId}`, `${task.id}:${callId}`); await c.redis.expire(`chpend:${l.kind}:${l.externalId}`, 900); await sendTo(l.kind, task.workspaceId, l.externalId, `Approval needed: ${reason.slice(0, 600)}\nReply YES or NO.`); } },
  };
}

export async function registerChannelRoutes(app: FastifyInstance, c: Ctx, notifier: ReturnType<typeof makeNotifier>) {
  const { prisma, redis } = c;
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => { try { done(null, Object.fromEntries(new URLSearchParams(String(body)))); } catch (e) { done(e as Error); } });

  app.post('/workspaces/:wid/channels/link-code', { preHandler: c.auth }, async req => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER'); const { kind } = z.object({ kind: z.enum(['telegram', 'sms']) }).parse(req.body); const code = linkCode();
    await redis.set(`chlink:${code}`, JSON.stringify({ wid, uid: req.userId, kind }), 'EX', 600);
    return { code, expiresInSeconds: 600, instructions: kind === 'telegram' ? `Open your Bloom bot in Telegram and send: /link ${code}` : `Text "LINK ${code}" to your Twilio number` };
  });
  app.get('/workspaces/:wid/channels', { preHandler: c.auth }, async req => { const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'VIEWER'); return (await prisma.channelLink.findMany({ where: { workspaceId: wid, userId: req.userId! } })).map(l => ({ id: l.id, kind: l.kind, externalId: l.kind === 'sms' ? l.externalId.replace(/\d(?=\d{3})/g, '•') : l.externalId, createdAt: l.createdAt })); });
  app.delete('/workspaces/:wid/channels/:lid', { preHandler: c.auth }, async req => { const { wid, lid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER'); const r = await prisma.channelLink.deleteMany({ where: { id: lid, workspaceId: wid, userId: req.userId! } }); return r.count ? { ok: true } : c.fail(404, 'not found'); });
  app.post('/workspaces/:wid/channels/telegram/webhook', { preHandler: c.auth }, async req => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'ADMIN'); const t = await getCreds<{ botToken: string; webhookSecret: string }>(prisma, c.masterKey, wid, 'telegram'); if (!t) return c.fail(400, 'connect Telegram in Settings → Integrations first');
    if (!/^https:\/\//.test(c.apiOrigin)) return c.fail(400, 'Telegram requires a public HTTPS API_ORIGIN');
    const r = await c.fetchImpl(`https://api.telegram.org/bot${t.botToken}/setWebhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: `${c.apiOrigin}/channels/telegram/${wid}/webhook`, secret_token: t.webhookSecret, allowed_updates: ['message'] }) });
    const j: any = await r.json().catch(() => ({})); if (!r.ok || !j.ok) return c.fail(502, `Telegram: ${j.description ?? r.status}`); return { ok: true };
  });

  /** Shared inbound logic for both channels. Returns the reply text (or null for none). */
  async function inbound(kind: 'telegram' | 'sms', wid: string, externalId: string, text: string): Promise<string | null> {
    const body = text.trim(); if (!body) return null; const reply = (m: string) => m;
    const lm = kind === 'telegram' ? /^\/link\s+([A-Z0-9]{6})$/i.exec(body) : /^link\s+([A-Z0-9]{6})$/i.exec(body);
    if (lm) { const raw = await redis.getdel(`chlink:${lm[1].toUpperCase()}`); const d = raw ? JSON.parse(raw) : null; if (!d || d.wid !== wid || d.kind !== kind) return reply('That link code is invalid or expired. Create a new one in Bloom → Worker → Channels.');
      await prisma.channelLink.upsert({ where: { kind_externalId: { kind, externalId } }, create: { workspaceId: wid, userId: d.uid, kind, externalId }, update: { workspaceId: wid, userId: d.uid } }); await c.audit(wid, d.uid, 'channel.link', { kind }); return reply('Linked ✅ Send me a task and I will work on it. Reply STOP to cancel the running task.'); }
    const link = await prisma.channelLink.findUnique({ where: { kind_externalId: { kind, externalId } } }); if (!link || link.workspaceId !== wid) return reply('This chat is not linked to a Bloom account. In Bloom → Worker → Channels create a code, then send it here.');
    const pend = `chpend:${kind}:${externalId}`; const up = body.toLowerCase().replace(/^\//, '');
    if (up === 'yes' || up === 'no' || up === 'y' || up === 'n') { const p = await redis.lpop(pend); if (!p) return reply('Nothing is waiting for approval.'); const [tid, ...rest] = p.split(':'); const callId = rest.join(':'); await redis.lpush(keys.approval(tid, callId), up.startsWith('y') ? '1' : '0'); await redis.expire(keys.approval(tid, callId), 900); await c.audit(wid, link.userId, 'channel.approval', { kind, approved: up.startsWith('y') }); return reply(up.startsWith('y') ? 'Approved.' : 'Denied.'); }
    if (up === 'stop') { const t = await prisma.workerTask.findFirst({ where: { workspaceId: wid, userId: link.userId, status: 'RUNNING' }, orderBy: { createdAt: 'desc' } }); if (!t) return reply('No running task.'); await redis.set(keys.abort(t.id), '1', 'EX', 3600); return reply('Stopping…'); }
    if (up === 'status') { const ts = await prisma.workerTask.findMany({ where: { workspaceId: wid, userId: link.userId }, orderBy: { createdAt: 'desc' }, take: 3 }); return reply(ts.length ? ts.map(t => `${t.status} — ${t.title}`).join('\n') : 'No tasks yet.'); }
    const keysRows = await prisma.providerKey.findMany({ where: { workspaceId: wid } }); const prov = ['anthropic', 'openai', 'gemini', 'opencode'].find(p => keysRows.some(k => k.provider === p)); if (!prov) return reply('No AI provider key is configured in this workspace (Bloom → Settings → Providers).');
    try { const t = await createTask(c.deps(), c.queue, { workspaceId: wid, userId: link.userId, prompt: body.slice(0, 4000), provider: prov, model: DEFAULT_MODEL[prov], autonomy: 'ask', source: kind }); return reply(`On it (task ${t.id.slice(-6)}). I will message you when done; risky steps will ask you YES/NO.`); }
    catch (e: any) { return reply(`Could not start: ${e.message}`); }
  }

  app.post('/channels/telegram/:wid/webhook', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { wid } = req.params as any; const t = await getCreds<{ botToken: string; webhookSecret: string }>(prisma, c.masterKey, wid, 'telegram');
    if (!t || !safeEq(String(req.headers['x-telegram-bot-api-secret-token'] ?? ''), t.webhookSecret)) return c.fail(401, 'unauthorized');
    const m = (req.body as any)?.message; if (!m?.text || m.chat?.type !== 'private') return reply.send({ ok: true }); // private chats only
    const out = await inbound('telegram', wid, String(m.chat.id), String(m.text)); if (out) await notifier.sendTo('telegram', wid, String(m.chat.id), out); return reply.send({ ok: true });
  });
  app.post('/channels/sms/:wid/inbound', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const { wid } = req.params as any; const t = await getCreds<{ authToken: string }>(prisma, c.masterKey, wid, 'twilio'); const params = (req.body ?? {}) as Record<string, string>;
    if (!t || !safeEq(String(req.headers['x-twilio-signature'] ?? ''), twilioSignature(t.authToken, `${c.apiOrigin}/channels/sms/${wid}/inbound`, params))) return c.fail(401, 'invalid signature');
    const out = await inbound('sms', wid, String(params.From ?? ''), String(params.Body ?? '')); const esc = (s: string) => s.replace(/[<>&]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[ch]!);
    return reply.header('content-type', 'text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${out ? `<Message>${esc(out.slice(0, 1500))}</Message>` : ''}</Response>`);
  });
}
