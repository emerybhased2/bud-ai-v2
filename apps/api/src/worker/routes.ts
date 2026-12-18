import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { PrismaClient, Role } from '@bloom/db';
import { newToken, sha256 } from '../crypto.js';
import { keys } from '../runner.js';
import { createTask, runAutomation, workerKeys, type WorkerDeps } from './engine.js';
import { remember } from './memory.js';

interface Ctx {
  prisma: PrismaClient; redis: Redis; deps: WorkerDeps; queue: Queue; auth: (req: FastifyRequest) => Promise<void>;
  requireRole: (uid: string, wid: string, min: Role) => Promise<unknown>; fail: (c: number, m: string) => never; audit: (wid: string, uid: string | undefined, a: string, d?: object) => Promise<unknown>;
}
const providerEnum = z.enum(['openai', 'anthropic', 'gemini', 'opencode']);
const cronOk = (c: string) => { const f = c.trim().split(/\s+/); if (f.length !== 5) return false; if (f[0] === '*' || /^\*\/([0-9]|[1-4][0-9]?)$/.test(f[0]) && Number(f[0].slice(2)) < 5) return false; return true; }; // 5 fields, no more often than every 5 minutes

export async function registerWorkerRoutes(app: FastifyInstance, c: Ctx) {
  const { prisma, redis, deps, queue } = c;
  const taskFor = async (req: FastifyRequest, id: string, min: Role) => { const t = await prisma.workerTask.findUnique({ where: { id } }); if (!t) return c.fail(404, 'not found'); await c.requireRole(req.userId!, t.workspaceId, min).catch(() => c.fail(404, 'not found')); return t; };

  // ---- tasks
  app.post('/workspaces/:wid/worker/tasks', { preHandler: c.auth }, async (req, reply) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER');
    const b = z.object({ prompt: z.string().min(1).max(20000), provider: providerEnum, model: z.string().min(1).max(100), autonomy: z.enum(['ask', 'auto']).default('ask'), machineId: z.string().max(40).optional() }).parse(req.body);
    if (b.machineId && !(await prisma.machine.findFirst({ where: { id: b.machineId, workspaceId: wid, revokedAt: null } }))) return c.fail(400, 'unknown machine');
    try { const t = await createTask(deps, queue, { workspaceId: wid, userId: req.userId, ...b }); await c.audit(wid, req.userId, 'worker.start', { taskId: t.id, autonomy: b.autonomy }); return reply.code(202).send({ id: t.id, status: t.status }); }
    catch (e: any) { return c.fail(e.statusCode ?? 500, e.message); }
  });
  app.get('/workspaces/:wid/worker/tasks', { preHandler: c.auth }, async req => { const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'VIEWER'); return (await prisma.workerTask.findMany({ where: { workspaceId: wid }, orderBy: { createdAt: 'desc' }, take: 50 })).map(({ prompt: _p, result: _r, ...t }) => t); });
  app.get('/worker/tasks/:id', { preHandler: c.auth }, async req => taskFor(req, (req.params as any).id, 'VIEWER'));
  app.get('/worker/tasks/:id/events', { preHandler: c.auth }, async (req, reply) => {
    const t = await taskFor(req, (req.params as any).id, 'VIEWER');
    reply.hijack(); reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const conn = redis.duplicate(); let closed = false; req.raw.on('close', () => { closed = true; conn.disconnect(); }); let last = String((req.query as any).after ?? req.headers['last-event-id'] ?? '0-0'); let ended = false;
    try { while (!closed && !ended) { const res = await conn.xread('COUNT', 100, 'BLOCK', 15000, 'STREAMS', keys.stream(t.id), last); if (!res) { reply.raw.write(': keep-alive\n\n'); continue; }
      for (const [id, f] of res[0][1]) { last = id; reply.raw.write(`id: ${id}\nevent: ${f[1]}\ndata: ${f[3]}\n\n`); if (f[1] === 'end') ended = true; } } } catch { /* client left */ }
    conn.disconnect(); if (!reply.raw.writableEnded) reply.raw.end();
  });
  app.post('/worker/tasks/:id/abort', { preHandler: c.auth }, async req => { const t = await taskFor(req, (req.params as any).id, 'MEMBER'); await redis.set(keys.abort(t.id), '1', 'EX', 3600); return { ok: true }; });
  app.post('/worker/tasks/:id/approvals/:callId', { preHandler: c.auth }, async req => {
    const t = await taskFor(req, (req.params as any).id, 'MEMBER'); const { callId } = req.params as any; const b = z.object({ approve: z.boolean() }).parse(req.body);
    await redis.lpush(keys.approval(t.id, callId), b.approve ? '1' : '0'); await redis.expire(keys.approval(t.id, callId), 900); return { ok: true };
  });
  app.get('/worker/tasks/:id/artifacts/:n', { preHandler: c.auth }, async (req, reply) => {
    const t = await taskFor(req, (req.params as any).id, 'VIEWER'); const b64 = await redis.get(workerKeys.shot(t.id, Number((req.params as any).n))); if (!b64) return c.fail(404, 'not found');
    return reply.header('content-type', 'image/png').header('cache-control', 'private, max-age=3600').send(Buffer.from(b64, 'base64'));
  });

  // ---- skills (Task 50)
  const skillBody = z.object({ name: z.string().min(1).max(60).regex(/^[\w .-]+$/), description: z.string().min(1).max(300), instructions: z.string().min(1).max(8000), triggers: z.array(z.string().min(1).max(40)).max(12).default([]), enabled: z.boolean().default(true) });
  app.get('/workspaces/:wid/skills', { preHandler: c.auth }, async req => { const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'VIEWER'); return prisma.skill.findMany({ where: { workspaceId: wid }, orderBy: { name: 'asc' } }); });
  app.post('/workspaces/:wid/skills', { preHandler: c.auth }, async (req, reply) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER'); const b = skillBody.parse(req.body);
    if (await prisma.skill.findUnique({ where: { workspaceId_name: { workspaceId: wid, name: b.name } } })) return c.fail(409, 'a skill with this name exists'); if ((await prisma.skill.count({ where: { workspaceId: wid } })) >= 100) return c.fail(402, 'skill limit reached');
    const s = await prisma.skill.create({ data: { workspaceId: wid, ...b } }); await c.audit(wid, req.userId, 'skill.create', { name: b.name }); return reply.code(201).send(s);
  });
  app.put('/workspaces/:wid/skills/:sid', { preHandler: c.auth }, async req => { const { wid, sid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER'); const b = skillBody.partial().parse(req.body); const r = await prisma.skill.updateMany({ where: { id: sid, workspaceId: wid }, data: b }); return r.count ? prisma.skill.findUnique({ where: { id: sid } }) : c.fail(404, 'not found'); });
  app.delete('/workspaces/:wid/skills/:sid', { preHandler: c.auth }, async req => { const { wid, sid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER'); const r = await prisma.skill.deleteMany({ where: { id: sid, workspaceId: wid } }); return r.count ? { ok: true } : c.fail(404, 'not found'); });

  // ---- memory (Task 54)
  app.get('/workspaces/:wid/memories', { preHandler: c.auth }, async req => { const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'VIEWER'); return prisma.memory.findMany({ where: { workspaceId: wid }, orderBy: { createdAt: 'desc' }, take: 200 }); });
  app.post('/workspaces/:wid/memories', { preHandler: c.auth }, async (req, reply) => { const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER'); const b = z.object({ content: z.string().min(1).max(2000), tags: z.array(z.string().max(30)).max(8).default([]) }).parse(req.body); try { return reply.code(201).send(await remember(prisma, wid, b.content, b.tags, 'user')); } catch (e: any) { return c.fail(400, e.message); } });
  app.delete('/workspaces/:wid/memories/:mid', { preHandler: c.auth }, async req => { const { wid, mid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER'); const r = await prisma.memory.deleteMany({ where: { id: mid, workspaceId: wid } }); return r.count ? { ok: true } : c.fail(404, 'not found'); });

  // ---- automations (Task 55): cron schedules (BullMQ job schedulers) and webhook triggers
  const sched = async (a: { id: string; cron: string | null; enabled: boolean }) => { if (a.cron && a.enabled) await queue.upsertJobScheduler(`auto:${a.id}`, { pattern: a.cron }, { name: 'automation', data: { automationId: a.id } }); else await queue.removeJobScheduler(`auto:${a.id}`).catch(() => {}); };
  const pub = ({ hookHash, ...a }: any) => ({ ...a, webhook: !!hookHash });
  app.get('/workspaces/:wid/automations', { preHandler: c.auth }, async req => { const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'VIEWER'); return (await prisma.automation.findMany({ where: { workspaceId: wid }, orderBy: { createdAt: 'desc' } })).map(pub); });
  app.post('/workspaces/:wid/automations', { preHandler: c.auth }, async (req, reply) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'ADMIN');
    const b = z.object({ name: z.string().min(1).max(80), prompt: z.string().min(1).max(20000), provider: providerEnum, model: z.string().min(1).max(100), autonomy: z.enum(['ask', 'auto']).default('ask'), cron: z.string().max(60).optional(), webhook: z.boolean().default(false) }).parse(req.body);
    if (!b.cron && !b.webhook) return c.fail(400, 'give a cron schedule and/or enable the webhook trigger'); if (b.cron && !cronOk(b.cron)) return c.fail(400, 'cron must have 5 fields and run no more often than every 5 minutes');
    if ((await prisma.automation.count({ where: { workspaceId: wid } })) >= 25) return c.fail(402, 'automation limit reached');
    const token = b.webhook ? newToken() : null; const { webhook: _w, ...data } = b;
    const a = await prisma.automation.create({ data: { workspaceId: wid, userId: req.userId, ...data, hookHash: token ? sha256(token) : null } });
    try { await sched(a); } catch (e: any) { await prisma.automation.delete({ where: { id: a.id } }); return c.fail(400, `invalid cron: ${e.message}`); }
    await c.audit(wid, req.userId, 'automation.create', { id: a.id, cron: a.cron, webhook: !!token }); return reply.code(201).send({ ...pub(a), ...(token ? { webhookUrl: `/hooks/automations/${token}`, note: 'shown once' } : {}) });
  });
  app.patch('/workspaces/:wid/automations/:aid', { preHandler: c.auth }, async req => {
    const { wid, aid } = req.params as any; await c.requireRole(req.userId!, wid, 'ADMIN'); const b = z.object({ enabled: z.boolean() }).parse(req.body);
    const a = await prisma.automation.findFirst({ where: { id: aid, workspaceId: wid } }); if (!a) return c.fail(404, 'not found'); const u = await prisma.automation.update({ where: { id: aid }, data: b }); await sched(u); return pub(u);
  });
  app.delete('/workspaces/:wid/automations/:aid', { preHandler: c.auth }, async req => { const { wid, aid } = req.params as any; await c.requireRole(req.userId!, wid, 'ADMIN'); const r = await prisma.automation.deleteMany({ where: { id: aid, workspaceId: wid } }); if (!r.count) return c.fail(404, 'not found'); await queue.removeJobScheduler(`auto:${aid}`).catch(() => {}); return { ok: true }; });
  app.post('/workspaces/:wid/automations/:aid/run', { preHandler: c.auth }, async req => { const { wid, aid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER'); if (!(await prisma.automation.findFirst({ where: { id: aid, workspaceId: wid } }))) return c.fail(404, 'not found'); await queue.add('automation', { automationId: aid }); return { ok: true }; });
  app.post('/hooks/automations/:token', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const a = await prisma.automation.findUnique({ where: { hookHash: sha256((req.params as any).token) } }); if (!a || !a.enabled) return c.fail(404, 'not found');
    const payload = typeof req.body === 'string' ? req.body : req.body ? JSON.stringify(req.body) : undefined; await queue.add('automation', { automationId: a.id, payload }); return reply.code(202).send({ ok: true });
  });
  /** Re-register cron schedulers after a restart (idempotent). */
  for (const a of await prisma.automation.findMany({ where: { enabled: true, cron: { not: null } } })) await sched(a).catch(() => {});
}
export { runAutomation };
