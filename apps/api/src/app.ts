import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PrismaClient, type Role } from '@bloom/db';
import { getProvider, type Provider } from '@bloom/ai';
import { runAgent } from '@bloom/agent';
import { ProcessSandbox, DockerSandbox, type SandboxDriver } from '@bloom/sandbox';
import { hashPassword, verifyPassword, newToken, sha256, encryptSecret, decryptSecret } from './crypto.js';

export interface AppOptions { prisma?: PrismaClient; masterKey: string; providerFor?: (id: string) => Provider; rateLimitMax?: number; logger?: boolean;
  /** Creates the execution sandbox for a run. Default: SANDBOX_DRIVER env ('docker' | 'process'). */
  sandboxFactory?: (dir: string) => Promise<SandboxDriver & { destroy?: () => Promise<void> }> }
const RANK: Record<Role, number> = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };
const SESSION_DAYS = 14;
const safePath = z.string().min(1).max(300).refine(p => !p.startsWith('/') && !p.split('/').includes('..') && !p.includes('\0'), 'invalid path');

declare module 'fastify' { interface FastifyRequest { userId?: string } }

export async function buildApp(opts: AppOptions) {
  const prisma = opts.prisma ?? new PrismaClient();
  const providerFor = opts.providerFor ?? getProvider;
  const driver = process.env.SANDBOX_DRIVER ?? 'process';
  if (!opts.sandboxFactory && driver !== 'docker' && process.env.NODE_ENV === 'production' && process.env.ALLOW_INSECURE_SANDBOX !== '1')
    throw new Error('Refusing to run untrusted code without isolation: set SANDBOX_DRIVER=docker (or ALLOW_INSECURE_SANDBOX=1 to override)');
  const sandboxFactory = opts.sandboxFactory ?? (async (dir: string) => driver === 'docker'
    ? new DockerSandbox(dir, { image: process.env.SANDBOX_IMAGE, network: process.env.SANDBOX_NETWORK === 'egress' ? 'egress' : 'none' }).start()
    : new ProcessSandbox(dir).init());
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 5 * 1024 * 1024 });
  await app.register(cors, { origin: process.env.WEB_ORIGIN ?? false, credentials: true });
  await app.register(rateLimit, { max: opts.rateLimitMax ?? 300, timeWindow: '1 minute' });
  app.addHook('onClose', async () => { if (!opts.prisma) await prisma.$disconnect(); });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'validation', issues: err.issues });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    app.log.error(err); return reply.code(500).send({ error: 'internal' });
  });
  const fail = (code: number, msg: string): never => { throw Object.assign(new Error(msg), { statusCode: code }); };

  async function auth(req: FastifyRequest) {
    const h = req.headers.authorization; if (!h?.startsWith('Bearer ')) fail(401, 'unauthenticated');
    const s = await prisma.session.findUnique({ where: { tokenHash: sha256(h!.slice(7)) } });
    if (!s || s.expiresAt < new Date()) fail(401, 'unauthenticated');
    req.userId = s!.userId;
  }
  async function requireRole(userId: string, workspaceId: string, min: Role) {
    const m = await prisma.membership.findUnique({ where: { userId_workspaceId: { userId, workspaceId } } });
    if (!m) fail(404, 'not found'); // don't leak existence
    if (RANK[m!.role] < RANK[min]) fail(403, 'forbidden');
    return m!;
  }
  async function projectFor(req: FastifyRequest, id: string, min: Role) {
    const p = await prisma.project.findUnique({ where: { id } }); if (!p) return fail(404, 'not found');
    await requireRole(req.userId!, p.workspaceId, min); return p;
  }
  const audit = (workspaceId: string, userId: string | undefined, action: string, detail?: object) =>
    prisma.auditLog.create({ data: { workspaceId, userId, action, detail } }).catch(() => {});

  async function newSession(userId: string) {
    const token = newToken();
    await prisma.session.create({ data: { userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5) } });
    return token;
  }

  app.get('/health', async () => ({ ok: true }));

  // ---- auth
  const creds = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(8).max(200), name: z.string().max(100).optional() });
  app.post('/auth/register', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = creds.parse(req.body);
    if (await prisma.user.findUnique({ where: { email: b.email } })) return fail(409, 'email already registered');
    const user = await prisma.user.create({ data: { email: b.email, name: b.name, passwordHash: await hashPassword(b.password),
      memberships: { create: { role: 'OWNER', workspace: { create: { name: `${b.name ?? b.email.split('@')[0]}'s workspace` } } } } }, include: { memberships: true } });
    return reply.code(201).send({ token: await newSession(user.id), user: { id: user.id, email: user.email, name: user.name }, workspaceId: user.memberships[0].workspaceId });
  });
  app.post('/auth/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const b = creds.pick({ email: true, password: true }).parse(req.body);
    const u = await prisma.user.findUnique({ where: { email: b.email } });
    const ok = u ? await verifyPassword(b.password, u.passwordHash) : (await verifyPassword(b.password, 'scrypt$00$00'), false);
    if (!u || !ok) return fail(401, 'invalid credentials');
    return { token: await newSession(u.id), user: { id: u.id, email: u.email, name: u.name } };
  });
  app.post('/auth/logout', { preHandler: auth }, async (req) => {
    await prisma.session.deleteMany({ where: { tokenHash: sha256(req.headers.authorization!.slice(7)) } }); return { ok: true };
  });
  app.get('/me', { preHandler: auth }, async (req) => {
    const u = await prisma.user.findUniqueOrThrow({ where: { id: req.userId }, include: { memberships: { include: { workspace: true } } } });
    return { id: u.id, email: u.email, name: u.name, workspaces: u.memberships.map(m => ({ id: m.workspaceId, name: m.workspace.name, role: m.role, credits: m.workspace.credits })) };
  });

  // ---- workspaces: members + provider keys
  app.post('/workspaces/:wid/members', { preHandler: auth }, async (req) => {
    const { wid } = req.params as { wid: string };
    const b = z.object({ email: z.string().email().toLowerCase(), role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']) }).parse(req.body);
    await requireRole(req.userId!, wid, 'ADMIN');
    const u = await prisma.user.findUnique({ where: { email: b.email } }); if (!u) return fail(404, 'user not found');
    await prisma.membership.upsert({ where: { userId_workspaceId: { userId: u.id, workspaceId: wid } }, create: { userId: u.id, workspaceId: wid, role: b.role }, update: { role: b.role } });
    await audit(wid, req.userId, 'member.upsert', { email: b.email, role: b.role }); return { ok: true };
  });
  app.put('/workspaces/:wid/provider-keys/:provider', { preHandler: auth }, async (req) => {
    const { wid, provider } = req.params as { wid: string; provider: string };
    const b = z.object({ apiKey: z.string().min(8).max(500) }).parse(req.body);
    if (!['openai', 'anthropic', 'gemini'].includes(provider)) return fail(400, 'unknown provider');
    await requireRole(req.userId!, wid, 'ADMIN');
    const data = { encrypted: encryptSecret(b.apiKey, opts.masterKey), hint: `…${b.apiKey.slice(-4)}` };
    await prisma.providerKey.upsert({ where: { workspaceId_provider: { workspaceId: wid, provider } }, create: { workspaceId: wid, provider, ...data }, update: data });
    await audit(wid, req.userId, 'providerKey.set', { provider }); return { provider, hint: data.hint };
  });
  app.get('/workspaces/:wid/provider-keys', { preHandler: auth }, async (req) => {
    const { wid } = req.params as { wid: string }; await requireRole(req.userId!, wid, 'MEMBER');
    return (await prisma.providerKey.findMany({ where: { workspaceId: wid } })).map(k => ({ provider: k.provider, hint: k.hint }));
  });

  // ---- projects
  app.post('/workspaces/:wid/projects', { preHandler: auth }, async (req, reply) => {
    const { wid } = req.params as { wid: string }; await requireRole(req.userId!, wid, 'MEMBER');
    const b = z.object({ name: z.string().min(1).max(100), description: z.string().max(2000).optional() }).parse(req.body);
    const p = await prisma.project.create({ data: { workspaceId: wid, ...b } }); await audit(wid, req.userId, 'project.create', { id: p.id });
    return reply.code(201).send(p);
  });
  app.get('/workspaces/:wid/projects', { preHandler: auth }, async (req) => {
    const { wid } = req.params as { wid: string }; await requireRole(req.userId!, wid, 'VIEWER');
    return prisma.project.findMany({ where: { workspaceId: wid }, orderBy: { updatedAt: 'desc' } });
  });
  app.delete('/projects/:id', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'ADMIN'); await prisma.project.delete({ where: { id: p.id } });
    await audit(p.workspaceId, req.userId, 'project.delete', { id: p.id }); return { ok: true };
  });

  // ---- files
  app.get('/projects/:id/files', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'VIEWER');
    return (await prisma.projectFile.findMany({ where: { projectId: p.id }, select: { path: true, updatedAt: true }, orderBy: { path: 'asc' } }));
  });
  app.get('/projects/:id/file', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'VIEWER');
    const path_ = safePath.parse((req.query as any).path);
    const f = await prisma.projectFile.findUnique({ where: { projectId_path: { projectId: p.id, path: path_ } } });
    return f ? { path: f.path, content: f.content } : fail(404, 'not found');
  });
  app.put('/projects/:id/file', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'MEMBER');
    const b = z.object({ path: safePath, content: z.string().max(2_000_000) }).parse(req.body);
    await prisma.projectFile.upsert({ where: { projectId_path: { projectId: p.id, path: b.path } }, create: { projectId: p.id, ...b }, update: { content: b.content } });
    await prisma.project.update({ where: { id: p.id }, data: {} }); return { ok: true };
  });
  app.delete('/projects/:id/file', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'MEMBER');
    await prisma.projectFile.deleteMany({ where: { projectId: p.id, path: safePath.parse((req.query as any).path) } }); return { ok: true };
  });

  // ---- checkpoints
  app.post('/projects/:id/checkpoints', { preHandler: auth }, async (req, reply) => {
    const p = await projectFor(req, (req.params as any).id, 'MEMBER');
    const label = z.object({ label: z.string().max(200).default('manual') }).parse(req.body ?? {}).label;
    const files = await prisma.projectFile.findMany({ where: { projectId: p.id } });
    const c = await prisma.checkpoint.create({ data: { projectId: p.id, label, snapshot: Object.fromEntries(files.map(f => [f.path, f.content])) } });
    return reply.code(201).send({ id: c.id, label: c.label, files: files.length });
  });
  app.get('/projects/:id/checkpoints', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'VIEWER');
    return (await prisma.checkpoint.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'desc' }, select: { id: true, label: true, createdAt: true } }));
  });
  app.post('/projects/:id/checkpoints/:cid/restore', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'MEMBER');
    const c = await prisma.checkpoint.findFirst({ where: { id: (req.params as any).cid, projectId: p.id } }); if (!c) return fail(404, 'not found');
    const snap = c.snapshot as Record<string, string>;
    await prisma.$transaction([prisma.projectFile.deleteMany({ where: { projectId: p.id } }),
      prisma.projectFile.createMany({ data: Object.entries(snap).map(([path, content]) => ({ projectId: p.id, path, content })) })]);
    await audit(p.workspaceId, req.userId, 'checkpoint.restore', { id: c.id }); return { ok: true, files: Object.keys(snap).length };
  });

  // ---- agent runs (SSE)
  const activeRuns = new Map<string, AbortController>();
  app.post('/projects/:id/runs', { preHandler: auth }, async (req, reply: FastifyReply) => {
    const p = await projectFor(req, (req.params as any).id, 'MEMBER');
    const b = z.object({ prompt: z.string().min(1).max(20000), provider: z.enum(['openai', 'anthropic', 'gemini']), model: z.string().min(1).max(100), maxSteps: z.number().int().min(1).max(50).default(25) }).parse(req.body);
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: p.workspaceId } });
    if (ws.credits <= 0) return fail(402, 'out of credits');
    const keyRow = await prisma.providerKey.findUnique({ where: { workspaceId_provider: { workspaceId: p.workspaceId, provider: b.provider } } });
    if (!keyRow) return fail(400, `no ${b.provider} API key configured for this workspace`);
    const apiKey = decryptSecret(keyRow.encrypted, opts.masterKey);

    const run = await prisma.agentRun.create({ data: { projectId: p.id, prompt: b.prompt, model: b.model } });
    const ac = new AbortController(); activeRuns.set(run.id, ac);
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const send = (event: string, data: unknown) => { if (!reply.raw.writableEnded) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    req.raw.on('close', () => ac.abort());
    send('run', { id: run.id });

    const dir = await mkdtemp(path.join(tmpdir(), 'bloom-run-'));
    let sb: (SandboxDriver & { destroy?: () => Promise<void> }) | undefined;
    let status: 'COMPLETED' | 'FAILED' | 'ABORTED' | 'MAX_STEPS' = 'FAILED', steps = 0, error: string | undefined, inTok = 0, outTok = 0;
    try {
      sb = await sandboxFactory(dir);
      const before = await prisma.projectFile.findMany({ where: { projectId: p.id } });
      for (const f of before) await sb.writeFile(f.path, f.content);
      const r = await runAgent(b.prompt, { provider: providerFor(b.provider), model: b.model, callOpts: { apiKey, baseUrl: process.env[`${b.provider.toUpperCase()}_BASE_URL`] }, sandbox: sb, maxSteps: b.maxSteps, signal: ac.signal,
        onEvent: e => { if (e.type === 'usage') { inTok += e.inputTokens; outTok += e.outputTokens; } send(e.type, e); },
        audit: a => void audit(p.workspaceId, req.userId, `agent.${a.tool}`, { outcome: a.outcome, runId: run.id }) });
      steps = r.steps;
      status = r.reason === 'completed' ? 'COMPLETED' : r.reason === 'max_steps' ? 'MAX_STEPS' : r.reason === 'aborted' ? 'ABORTED' : 'FAILED';
      // sync sandbox -> DB
      const after = new Map<string, string>(); for (const f of await sb.listFiles()) { try { after.set(f, await sb.readFile(f)); } catch { /* binary/unreadable */ } }
      const beforeMap = new Map(before.map(f => [f.path, f.content]));
      const deletes = [...beforeMap.keys()].filter(k => !after.has(k));
      const changed = [...after].filter(([k, v]) => beforeMap.get(k) !== v && Buffer.byteLength(v) < 2_000_000);
      await prisma.$transaction([
        prisma.projectFile.deleteMany({ where: { projectId: p.id, path: { in: deletes } } }),
        ...changed.map(([path_, content]) => prisma.projectFile.upsert({ where: { projectId_path: { projectId: p.id, path: path_ } }, create: { projectId: p.id, path: path_, content }, update: { content } })),
      ]);
      send('files_synced', { changed: changed.map(c => c[0]), deleted: deletes });
    } catch (e: any) { error = String(e.message).replaceAll(apiKey, '[REDACTED]'); send('error', { error }); }
    finally {
      activeRuns.delete(run.id); await sb?.destroy?.().catch(() => {}); await rm(dir, { recursive: true, force: true });
      const cost = Math.max(1, Math.ceil((inTok + outTok) / 1000));
      await prisma.$transaction([
        prisma.agentRun.update({ where: { id: run.id }, data: { status, steps, error, finishedAt: new Date() } }),
        prisma.usageRecord.create({ data: { workspaceId: p.workspaceId, provider: b.provider, model: b.model, inputTokens: inTok, outputTokens: outTok } }),
        prisma.workspace.update({ where: { id: p.workspaceId }, data: { credits: { decrement: cost } } }),
      ]);
      await audit(p.workspaceId, req.userId, 'agent.run', { runId: run.id, status });
      send('end', { status }); reply.raw.end();
    }
  });
  app.post('/runs/:rid/abort', { preHandler: auth }, async (req) => {
    const run = await prisma.agentRun.findUnique({ where: { id: (req.params as any).rid } }); if (!run) return fail(404, 'not found');
    await projectFor(req, run.projectId, 'MEMBER'); activeRuns.get(run.id)?.abort(); return { ok: true };
  });

  return app;
}
