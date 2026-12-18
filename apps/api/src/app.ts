import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import { refreshFreeCredits } from './plans.js';
import { registerOps } from './ops.js';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { z } from 'zod';
import path from 'node:path';
import { PrismaClient, type Role } from '@bloom/db';
import { getProvider, type Provider } from '@bloom/ai';
import { registerDeployRoutes } from './deploy-routes.js';
import { registerGitRoutes } from './git-routes.js';
import { MachineHub, registerMachineRoutes } from './machines.js';
import { createWorkerQueue, startWorkerEngine, type WorkerDeps } from './worker/engine.js';
import { registerWorkerRoutes } from './worker/routes.js';
import { registerChannelRoutes, makeNotifier } from './channels.js';
import type { BrowserOptions } from './worker/browser.js';
import { registerGeneratorRoutes } from './generator-routes.js';
import { getTemplate } from '@bloom/templates';
import { registerIntegrationRoutes } from './integrations.js';
import { registerAccountRoutes } from './account-routes.js';
import { mailerFromEnv, type Mailer } from './mailer.js';
import { planOf } from './plans.js';
import { registerWorkspaceRoutes, reapIdleWorkspaces } from './workspace-routes.js';
import { syncIn, syncOut, usedKey, workspacesDir, type WorkspaceFactory } from './workspace.js';
import { execFile } from 'node:child_process';
import { createRunQueue, startWorker, newRedis, emit, keys, type RunJob, type SandboxLike } from './runner.js';
import { ProcessSandbox, DockerSandbox } from '@bloom/sandbox';
import { hashPassword, verifyPassword, newToken, sha256, encryptSecret, decryptSecret } from './crypto.js';

export interface AppOptions { workerBrowser?: BrowserOptions; workerCheckIp?: (ip: string) => boolean; workerMaxSteps?: number; prisma?: PrismaClient; masterKey: string; providerFor?: (id: string) => Provider; rateLimitMax?: number; logger?: boolean;
  /** Creates the execution sandbox for a run. Default: SANDBOX_DRIVER env ('docker' | 'process'). */
  /** Creates/attaches the project's workspace sandbox. Default per SANDBOX_DRIVER ('docker' persistent per-project container | 'process' dev only). */
  sandboxFactory?: WorkspaceFactory; previewDomain?: string; previewResolve?: (projectId: string) => Promise<string | null>; spawnTerm?: (projectId: string) => any; reattachMs?: number; reapIntervalMs?: number;
  mailer?: Mailer; deployPollMs?: number; awsFactory?: any; fetchImpl?: typeof fetch; webOrigin?: string; apiOrigin?: string;
  redisUrl?: string; queueName?: string; /** run the queue worker inside this process (default true); set false when running `worker.ts` separately */ inlineWorker?: boolean }
const RANK: Record<Role, number> = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };
const SESSION_DAYS = 14;
/** Custom provider endpoints (OpenRouter, Azure, LiteLLM, Ollama...) are fetched server-side: block SSRF to cloud metadata / link-local; loopback/private only when explicitly allowed. */
function assertSafeBaseUrl(raw: string, fail: (c: number, m: string) => never) {
  const u = new URL(raw); if (!['https:', 'http:'].includes(u.protocol)) fail(400, 'baseUrl must be http(s)');
  const h = u.hostname.toLowerCase();
  if (/^169\.254\./.test(h) || h === 'metadata.google.internal' || h === '[fd00:ec2::254]') fail(400, 'baseUrl host is not allowed');
  const priv = h === 'localhost' || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === '[::1]';
  if (priv && process.env.ALLOW_PRIVATE_PROVIDER_URLS !== '1') fail(400, 'private/loopback baseUrl is disabled (set ALLOW_PRIVATE_PROVIDER_URLS=1 for self-hosted models)');
  if (u.protocol === 'http:' && !priv) fail(400, 'use https for remote endpoints');
}
const safePath = z.string().min(1).max(300).refine(p => !p.startsWith('/') && !p.split('/').includes('..') && !p.includes('\0'), 'invalid path');

declare module 'fastify' { interface FastifyRequest { userId?: string } }

export async function buildApp(opts: AppOptions) {
  const prisma = opts.prisma ?? new PrismaClient();
  const providerFor = opts.providerFor ?? getProvider;
  let queueRef: unknown; let redisRef: ReturnType<typeof newRedis> | undefined; const redisClient = () => redisRef!;
  const driver = process.env.SANDBOX_DRIVER ?? 'process';
  if (!opts.sandboxFactory && driver !== 'docker' && process.env.NODE_ENV === 'production' && process.env.ALLOW_INSECURE_SANDBOX !== '1')
    throw new Error('Refusing to run untrusted code without isolation: set SANDBOX_DRIVER=docker (or ALLOW_INSECURE_SANDBOX=1 to override)');
  const sandboxFactory: WorkspaceFactory = opts.sandboxFactory ?? (async (dir, projectId) => driver === 'docker'
    ? new DockerSandbox(dir, { name: `bloom-p-${projectId}`, image: process.env.SANDBOX_IMAGE, network: process.env.SANDBOX_NETWORK === 'egress' ? 'egress' : 'internal' }).start()
    : new ProcessSandbox(dir).init());
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 5 * 1024 * 1024 });
  await app.register(cors, { origin: process.env.WEB_ORIGIN ?? false, credentials: true });
  registerOps(app, { prisma, redis: () => redisClient(), queues: () => [{ name: 'agent-runs', count: () => (queueRef as any).getJobCounts('waiting', 'active', 'failed', 'delayed') }] });
  await app.register(rateLimit, { max: opts.rateLimitMax ?? 300, timeWindow: '1 minute' });
  app.addHook('onClose', async () => { if (!opts.prisma) await prisma.$disconnect(); });

  app.setErrorHandler((err: any, _req, reply) => {
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'validation', issues: err.issues });
    if (err.statusCode && (err.statusCode < 500 || err.statusCode === 501)) return reply.code(err.statusCode).send({ error: err.message });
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

  /** If the project's workspace is live (terminal/agent/preview), keep it and the DB coherent. */
  async function liveWorkspace(projectId: string) {
    if (!(await redisClient().exists(usedKey(projectId)))) return null;
    return sandboxFactory(path.join(workspacesDir(), projectId), projectId).catch(() => null);
  }
  async function newSession(userId: string) {
    const token = newToken();
    await prisma.session.create({ data: { userId, tokenHash: sha256(token), expiresAt: new Date(Date.now() + SESSION_DAYS * 864e5) } });
    return token;
  }

  // Free OpenCode Zen models (public catalogue; free = $0 in and out, chat-completions, tool-capable). Cached 10 min.
  let zen: { at: number; models: { id: string; name: string; context: number }[] } | null = null;
  app.get('/catalog/opencode-free', { preHandler: auth }, async () => {
    if (zen && Date.now() - zen.at < 600_000) return zen.models;
    try {
      const r = await (opts.fetchImpl ?? fetch)('https://opencode.ai/zen/v1/models', { headers: { 'user-agent': 'bloom' }, signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(String(r.status));
      const d: any = await r.json(); const free = (d.data ?? []).filter((m: any) => m.type === 'chat' && m.recommended_api === 'chat-completions' && m.capabilities?.tools?.supported && m.cost?.text?.input?.price === 0 && m.cost?.text?.output?.price === 0)
        .map((m: any) => ({ id: m.id as string, name: (m.name ?? m.id) as string, context: (m.limit?.context ?? 0) as number }));
      if (free.length) zen = { at: Date.now(), models: free };
    } catch { /* fall through to cache / empty: the UI has a built-in fallback list */ }
    return zen?.models ?? [];
  });
  app.get('/health', async () => ({ ok: true }));

  // ---- auth
  const creds = z.object({ email: z.string().email().toLowerCase(), password: z.string().min(8).max(200), name: z.string().max(100).optional() });
  app.post('/auth/register', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const b = creds.parse(req.body);
    if (await prisma.user.findUnique({ where: { email: b.email } })) return fail(409, 'email already registered');
    const user = await prisma.user.create({ data: { email: b.email, name: b.name, passwordHash: await hashPassword(b.password),
      memberships: { create: { role: 'OWNER', workspace: { create: { name: `${b.name ?? b.email.split('@')[0]}'s workspace` } } } } }, include: { memberships: true } });
    await (app as any).sendVerifyEmail?.(user.id, user.email).catch(() => {});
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
    return { id: u.id, email: u.email, name: u.name, avatarUrl: u.avatarUrl, preferences: u.preferences, emailVerified: !!u.emailVerifiedAt, workspaces: u.memberships.map(m => ({ id: m.workspaceId, name: m.workspace.name, role: m.role, credits: m.workspace.credits, plan: m.workspace.plan })) };
  });

  // ---- workspaces: members + provider keys
  app.post('/workspaces/:wid/members', { preHandler: auth }, async (req) => {
    const { wid } = req.params as { wid: string };
    const b = z.object({ email: z.string().email().toLowerCase(), role: z.enum(['ADMIN', 'MEMBER', 'VIEWER']) }).parse(req.body);
    await requireRole(req.userId!, wid, 'ADMIN');
    const u = await prisma.user.findUnique({ where: { email: b.email } }); if (!u) return fail(404, 'user not found');
    const wsRow = await prisma.workspace.findUniqueOrThrow({ where: { id: wid } });
    if (!(await prisma.membership.findUnique({ where: { userId_workspaceId: { userId: u.id, workspaceId: wid } } })) && (await prisma.membership.count({ where: { workspaceId: wid } })) >= planOf(wsRow.plan).maxMembers) return fail(402, `plan limit reached: the ${planOf(wsRow.plan).name} plan allows ${planOf(wsRow.plan).maxMembers} member(s)`);
    await prisma.membership.upsert({ where: { userId_workspaceId: { userId: u.id, workspaceId: wid } }, create: { userId: u.id, workspaceId: wid, role: b.role }, update: { role: b.role } });
    await audit(wid, req.userId, 'member.upsert', { email: b.email, role: b.role }); return { ok: true };
  });
  app.put('/workspaces/:wid/provider-keys/:provider', { preHandler: auth }, async (req) => {
    const { wid, provider } = req.params as { wid: string; provider: string };
    const b = z.object({ apiKey: z.string().min(8).max(500), baseUrl: z.string().url().max(300).nullable().optional() }).parse(req.body);
    if (b.baseUrl) assertSafeBaseUrl(b.baseUrl, fail);
    if (!['openai', 'anthropic', 'gemini', 'opencode'].includes(provider)) return fail(400, 'unknown provider');
    await requireRole(req.userId!, wid, 'ADMIN');
    const data = { encrypted: encryptSecret(b.apiKey, opts.masterKey), hint: `…${b.apiKey.slice(-4)}`, baseUrl: b.baseUrl ?? null };
    await prisma.providerKey.upsert({ where: { workspaceId_provider: { workspaceId: wid, provider } }, create: { workspaceId: wid, provider, ...data }, update: data });
    await audit(wid, req.userId, 'providerKey.set', { provider }); return { provider, hint: data.hint };
  });
  app.get('/workspaces/:wid/provider-keys', { preHandler: auth }, async (req) => {
    const { wid } = req.params as { wid: string }; await requireRole(req.userId!, wid, 'MEMBER');
    return (await prisma.providerKey.findMany({ where: { workspaceId: wid } })).map(k => ({ provider: k.provider, hint: k.hint, baseUrl: k.baseUrl }));
  });

  // ---- projects
  app.post('/workspaces/:wid/projects', { preHandler: auth }, async (req, reply) => {
    const { wid } = req.params as { wid: string }; await requireRole(req.userId!, wid, 'MEMBER');
    const b = z.object({ name: z.string().min(1).max(100), description: z.string().max(2000).optional(), template: z.string().max(60).optional() }).parse(req.body);
    const tpl = b.template ? getTemplate(b.template) : undefined; if (b.template && !tpl) return fail(400, 'unknown template');
    const wsRow = await prisma.workspace.findUniqueOrThrow({ where: { id: wid } });
    if ((await prisma.project.count({ where: { workspaceId: wid } })) >= planOf(wsRow.plan).maxProjects) return fail(402, `plan limit reached: the ${planOf(wsRow.plan).name} plan allows ${planOf(wsRow.plan).maxProjects} projects`);
    const { template: _t, ...pdata } = b; const p = await prisma.project.create({ data: { workspaceId: wid, ...pdata } }); if (tpl) await app.applyTemplate(p.id, tpl, false); await audit(wid, req.userId, 'project.create', { id: p.id, template: tpl?.id });
    return reply.code(201).send(p);
  });
  app.get('/workspaces/:wid/projects', { preHandler: auth }, async (req) => {
    const { wid } = req.params as { wid: string }; await requireRole(req.userId!, wid, 'VIEWER');
    return prisma.project.findMany({ where: { workspaceId: wid }, orderBy: { updatedAt: 'desc' } });
  });
  app.patch('/projects/:id', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'MEMBER'); const b = z.object({ name: z.string().min(1).max(100) }).parse(req.body);
    const u = await prisma.project.update({ where: { id: p.id }, data: { name: b.name.trim() } }); await audit(p.workspaceId, req.userId, 'project.rename', { id: p.id }); return u;
  });
  app.delete('/projects/:id', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'ADMIN'); await prisma.project.delete({ where: { id: p.id } });
    await audit(p.workspaceId, req.userId, 'project.delete', { id: p.id }); return { ok: true };
  });

  // ---- files
  app.get('/projects/:id/files', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'VIEWER');
    const live = await liveWorkspace(p.id); if (live) await syncOut(prisma, p.id, live);
    return (await prisma.projectFile.findMany({ where: { projectId: p.id }, select: { path: true, updatedAt: true }, orderBy: { path: 'asc' } }));
  });
  app.get('/projects/:id/file', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'VIEWER');
    const path_ = safePath.parse((req.query as any).path);
    const live = await liveWorkspace(p.id); if (live) await syncOut(prisma, p.id, live);
    const f = await prisma.projectFile.findUnique({ where: { projectId_path: { projectId: p.id, path: path_ } } });
    return f ? { path: f.path, content: f.content } : fail(404, 'not found');
  });
  app.put('/projects/:id/file', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'MEMBER');
    const b = z.object({ path: safePath, content: z.string().max(2_000_000) }).parse(req.body);
    await prisma.projectFile.upsert({ where: { projectId_path: { projectId: p.id, path: b.path } }, create: { projectId: p.id, ...b }, update: { content: b.content } });
    await prisma.project.update({ where: { id: p.id }, data: {} });
    const live = await liveWorkspace(p.id); if (live) await live.writeFile(b.path, b.content);
    return { ok: true };
  });
  app.delete('/projects/:id/file', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'MEMBER');
    const fp = safePath.parse((req.query as any).path);
    await prisma.projectFile.deleteMany({ where: { projectId: p.id, path: fp } });
    const live = await liveWorkspace(p.id); if (live) await live.deleteFile(fp);
    return { ok: true };
  });

  app.get('/projects/:id/search', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'VIEWER');
    const { q, regex } = z.object({ q: z.string().min(1).max(200), regex: z.enum(['0', '1']).default('0') }).parse(req.query);
    let re: RegExp; try { re = new RegExp(regex === '1' ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); } catch { return fail(400, 'invalid regex'); }
    const live = await liveWorkspace(p.id); if (live) await syncOut(prisma, p.id, live);
    const out: { path: string; line: number; text: string }[] = [];
    for (const f of await prisma.projectFile.findMany({ where: { projectId: p.id }, orderBy: { path: 'asc' } })) {
      const ls = f.content.split('\n'); for (let i = 0; i < ls.length && out.length < 200; i++) if (re.test(ls[i])) out.push({ path: f.path, line: i + 1, text: ls[i].slice(0, 200) });
      if (out.length >= 200) break;
    }
    return out;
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
    const live = await liveWorkspace(p.id);
    if (live) { for (const f of await live.listFiles()) if (f !== '.bloom-synced') await live.deleteFile(f); await syncIn(prisma, p.id, live); }
    await audit(p.workspaceId, req.userId, 'checkpoint.restore', { id: c.id }); return { ok: true, files: Object.keys(snap).length };
  });

  // ---- agent runs: queued (BullMQ), events replayable from a Redis stream
  const redisUrl = opts.redisUrl ?? process.env.REDIS_URL ?? 'redis://localhost:6379';
  redisRef = newRedis(redisUrl); const redis = redisRef; const queue = createRunQueue(redis, opts.queueName); queueRef = queue;
  const inline = opts.inlineWorker !== false ? startWorker({ queueName: opts.queueName, prisma, redisUrl, masterKey: opts.masterKey, providerFor, sandboxFactory }) : undefined;
  app.addHook('onClose', async () => { await inline?.close(); await queue.close(); redis.disconnect(); });

  const webOrigin = opts.webOrigin ?? process.env.WEB_ORIGIN ?? 'http://localhost:3000';
  await registerAccountRoutes(app, { prisma, redis, mailer: opts.mailer ?? mailerFromEnv(), fetchImpl: opts.fetchImpl ?? fetch, webOrigin, apiOrigin: opts.apiOrigin ?? process.env.API_ORIGIN ?? `http://localhost:${process.env.PORT ?? 4000}`, auth, requireRole, fail, newSession, audit });
  const fetchImpl = opts.fetchImpl ?? fetch; const apiOrigin = opts.apiOrigin ?? process.env.API_ORIGIN ?? `http://localhost:${process.env.PORT ?? 4000}`;
  await registerIntegrationRoutes(app, { prisma, redis, masterKey: opts.masterKey, fetchImpl, webOrigin, apiOrigin, auth, requireRole, fail, audit });
  await registerGeneratorRoutes(app, { prisma, redis, factory: sandboxFactory, auth, projectFor: projectFor as any, fail, audit });
  await registerGitRoutes(app, { prisma, redis, masterKey: opts.masterKey, fetchImpl, auth, projectFor: projectFor as any, requireRole, fail, audit });
  // ---- Phase 7: AI Worker
  const hub = new MachineHub(); app.decorate('machineHub', hub);
  const wq = `${opts.queueName ?? 'agent-runs'}-worker`; const wqueue = createWorkerQueue(redis, wq); let workerDeps!: WorkerDeps;
  const notifier = makeNotifier({ prisma, redis, masterKey: opts.masterKey, fetchImpl });
  workerDeps = { prisma, redisUrl, redis, masterKey: opts.masterKey, providerFor, fetchImpl, hub, notifier, queueName: wq, inline: opts.inlineWorker !== false, browserOptions: opts.workerBrowser, checkIp: opts.workerCheckIp, maxSteps: opts.workerMaxSteps };
  const wengine = workerDeps.inline ? startWorkerEngine(workerDeps, wqueue) : undefined;
  app.addHook('onClose', async () => { await wengine?.close(); await wqueue.close(); });
  await registerMachineRoutes(app, { prisma, redis, hub, auth, requireRole, fail, audit });
  await registerWorkerRoutes(app, { prisma, redis, deps: workerDeps, queue: wqueue, auth, requireRole, fail, audit });
  await registerChannelRoutes(app, { prisma, redis, masterKey: opts.masterKey, fetchImpl, apiOrigin: opts.apiOrigin ?? process.env.API_ORIGIN ?? `http://localhost:${process.env.PORT ?? 4000}`, deps: () => workerDeps, queue: wqueue, auth, requireRole, fail, audit }, notifier);
  await registerDeployRoutes(app, { prisma, redisUrl, redis, masterKey: opts.masterKey, fetchImpl, factory: sandboxFactory, queueName: opts.queueName, inlineWorker: opts.inlineWorker !== false, pollMs: opts.deployPollMs, aws: opts.awsFactory, auth, projectFor: projectFor as any, fail, audit });
  await registerWorkspaceRoutes(app, { prisma, redis, spawnTerm: opts.spawnTerm, reattachMs: opts.reattachMs, previewResolve: opts.previewResolve, factory: sandboxFactory, auth, projectFor: projectFor as any, fail, previewDomain: opts.previewDomain ?? process.env.PREVIEW_DOMAIN ?? `localhost:${process.env.PORT ?? 4000}` });
  const dk = (args: string[]) => new Promise<string>(res => execFile('docker', args, (_e, out) => res(String(out ?? ''))));
  const reapMs = opts.reapIntervalMs ?? (driver === 'docker' ? 60_000 : 0);
  const reaper = reapMs > 0 ? setInterval(() => void reapIdleWorkspaces(redis, dk).catch(() => {}), reapMs) : undefined;
  app.addHook('onClose', async () => { if (reaper) clearInterval(reaper); });

  async function runFor(req: FastifyRequest, runId: string, min: Role) {
    const run = await prisma.agentRun.findUnique({ where: { id: runId } }); if (!run) return fail(404, 'not found');
    await projectFor(req, run.projectId, min); return run;
  }
  app.post('/projects/:id/runs', { preHandler: auth }, async (req, reply) => {
    const p = await projectFor(req, (req.params as any).id, 'MEMBER');
    const b = z.object({ prompt: z.string().min(1).max(20000), provider: z.enum(['openai', 'anthropic', 'gemini', 'opencode']), model: z.string().min(1).max(100), maxSteps: z.number().int().min(1).max(50).default(25), conversationId: z.string().optional() }).parse(req.body);
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: p.workspaceId } });
    if ((await refreshFreeCredits(prisma, ws)) <= 0) return fail(402, 'out of credits');
    if (!(await prisma.providerKey.findUnique({ where: { workspaceId_provider: { workspaceId: p.workspaceId, provider: b.provider } } }))) return fail(400, `no ${b.provider} API key configured for this workspace`);
    let convo = b.conversationId ? await prisma.conversation.findFirst({ where: { id: b.conversationId, projectId: p.id } }) : await prisma.conversation.findFirst({ where: { projectId: p.id }, orderBy: { createdAt: 'desc' } });
    if (b.conversationId && !convo) return fail(404, 'conversation not found');
    convo ??= await prisma.conversation.create({ data: { projectId: p.id } });
    const run = await prisma.agentRun.create({ data: { projectId: p.id, prompt: b.prompt, model: b.model, conversationId: convo.id, userId: req.userId } });
    if (!(await redis.set(keys.lock(p.id), run.id, 'EX', 3600, 'NX'))) { await prisma.agentRun.delete({ where: { id: run.id } }); return fail(409, 'another run is already active on this project'); }
    await emit(redis, run.id, 'run', { id: run.id, conversationId: convo.id });
    await queue.add('run', { runId: run.id, projectId: p.id, workspaceId: p.workspaceId, userId: req.userId!, conversationId: convo.id, prompt: b.prompt, provider: b.provider, model: b.model, maxSteps: Math.min(b.maxSteps, planOf(ws.plan).maxSteps) } satisfies RunJob, { jobId: run.id });
    return reply.code(202).send({ runId: run.id, conversationId: convo.id });
  });
  /** SSE stream of run events. Replayable: pass ?after=<stream-id> or Last-Event-ID to resume. */
  app.get('/runs/:rid/events', { preHandler: auth }, async (req, reply) => {
    const run = await runFor(req, (req.params as any).rid, 'VIEWER');
    reply.hijack(); reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const conn = redis.duplicate(); let closed = false; req.raw.on('close', () => { closed = true; conn.disconnect(); });
    let last = String((req.query as any).after ?? req.headers['last-event-id'] ?? '0-0'); let ended = false;
    try {
      while (!closed && !ended) {
        const res = await conn.xread('COUNT', 100, 'BLOCK', 15000, 'STREAMS', keys.stream(run.id), last);
        if (!res) { reply.raw.write(': keep-alive\n\n'); continue; }
        for (const [id, f] of res[0][1]) { last = id; const ev = f[1]; reply.raw.write(`id: ${id}\nevent: ${ev}\ndata: ${f[3]}\n\n`); if (ev === 'end') ended = true; }
      }
    } catch { /* client went away */ }
    conn.disconnect(); if (!reply.raw.writableEnded) reply.raw.end();
  });
  app.post('/runs/:rid/abort', { preHandler: auth }, async (req) => {
    const run = await runFor(req, (req.params as any).rid, 'MEMBER'); await redis.set(keys.abort(run.id), '1', 'EX', 3600); return { ok: true };
  });
  app.post('/runs/:rid/approvals/:callId', { preHandler: auth }, async (req) => {
    const run = await runFor(req, (req.params as any).rid, 'MEMBER'); const { callId } = req.params as any;
    const b = z.object({ approve: z.boolean() }).parse(req.body);
    await redis.lpush(keys.approval(run.id, callId), b.approve ? '1' : '0'); await redis.expire(keys.approval(run.id, callId), 600); return { ok: true };
  });
  app.get('/runs/:rid', { preHandler: auth }, async (req) => runFor(req, (req.params as any).rid, 'VIEWER'));
  app.get('/projects/:id/conversation', { preHandler: auth }, async (req) => {
    const p = await projectFor(req, (req.params as any).id, 'VIEWER');
    const c = await prisma.conversation.findFirst({ where: { projectId: p.id }, orderBy: { createdAt: 'desc' } });
    if (!c) return { conversationId: null, messages: [] };
    const msgs = await prisma.chatMessage.findMany({ where: { conversationId: c.id }, orderBy: { createdAt: 'asc' } });
    const active = await prisma.agentRun.findFirst({ where: { projectId: p.id, status: 'RUNNING' }, orderBy: { createdAt: 'desc' } });
    return { conversationId: c.id, messages: msgs.map(m => m.data), activeRunId: active?.id ?? null };
  });
  app.get('/workspaces/:wid/audit', { preHandler: auth }, async (req) => {
    const { wid } = req.params as any; await requireRole(req.userId!, wid, 'ADMIN');
    return prisma.auditLog.findMany({ where: { workspaceId: wid }, orderBy: { createdAt: 'desc' }, take: 200 });
  });

  return app;
}

declare module 'fastify' { interface FastifyInstance { machineHub: MachineHub } }
