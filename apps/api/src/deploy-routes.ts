import type { FastifyInstance, FastifyRequest } from 'fastify';
import { Queue, Worker, type Job } from 'bullmq';
import { zipSync, strToU8 } from 'fflate';
import path from 'node:path';
import type { Redis } from 'ioredis';
import type { PrismaClient, Role } from '@bloom/db';
import { redact } from '@bloom/sandbox';
import { z } from 'zod';
import { deployConfigSchema, type DeployConfig, TARGETS, toDeployFiles, collectDir, slugify, bundleExtras } from './deploy.js';
import { getCreds } from './integrations.js';
import { openWorkspace, workspacesDir, type WorkspaceFactory } from './workspace.js';
import { newRedis } from './runner.js';

interface Ctx {
  prisma: PrismaClient; redisUrl: string; redis: Redis; masterKey: string; fetchImpl: typeof fetch; factory: WorkspaceFactory; queueName?: string; inlineWorker: boolean; pollMs?: number; aws?: any;
  auth: (req: FastifyRequest) => Promise<void>; projectFor: (req: FastifyRequest, id: string, min: Role) => Promise<{ id: string; workspaceId: string; name: string; deployConfig: unknown }>;
  fail: (c: number, m: string) => never; audit: (wid: string, uid: string | undefined, a: string, d?: object) => Promise<unknown>;
}
const isEnv = (p: string) => /(^|\/)\.env(\.|$)/.test(p);

export async function registerDeployRoutes(app: FastifyInstance, c: Ctx) {
  const { prisma } = c; const qn = `${c.queueName ?? 'agent-runs'}-deploys`;
  const queue = new Queue<{ deploymentId: string }>(qn, { connection: c.redis, defaultJobOptions: { removeOnComplete: 100, removeOnFail: 100, attempts: 1 } });
  const worker = c.inlineWorker ? new Worker<{ deploymentId: string }>(qn, j => processDeploy(j), { connection: newRedis(c.redisUrl), concurrency: 2 }) : undefined; worker?.on('error', () => {});
  app.addHook('onClose', async () => { await worker?.close(); await queue.close(); });

  async function processDeploy(job: Job<{ deploymentId: string }>) {
    const dep = await prisma.deployment.findUniqueOrThrow({ where: { id: job.data.deploymentId }, include: { project: true } }); const project = dep.project;
    let logs = ''; let dirty = false; let secrets: string[] = [];
    const flush = async () => { dirty = false; await prisma.deployment.update({ where: { id: dep.id }, data: { logs } }).catch(() => {}); };
    const log = (s: string) => { logs += redact(s, secrets).replace(/\n?$/, '\n'); if (!dirty) { dirty = true; setTimeout(flush, 800); } };
    const setStatus = (status: any, extra: object = {}) => prisma.deployment.update({ where: { id: dep.id }, data: { status, ...extra } });
    try {
      const cfg = deployConfigSchema.parse({ ...(project.deployConfig as object), target: dep.target });
      const creds = await getCreds(prisma, c.masterKey, project.workspaceId, cfg.target); if (!creds) throw new Error(`${cfg.target} is not connected: add credentials in Settings → Integrations`);
      secrets = Object.values(creds).filter((v): v is string => typeof v === 'string' && v.length > 8);
      let entries: [string, Buffer][];
      if (cfg.buildCommand || cfg.installCommand) {
        await setStatus('BUILDING'); log('Preparing build workspace…');
        const sb: any = await openWorkspace({ prisma, redis: c.redis, factory: c.factory }, project.id);
        if (sb.kind !== 'docker') throw new Error('builds run project code and require SANDBOX_DRIVER=docker');
        for (const [label, cmd] of [['install', cfg.installCommand], ['build', cfg.buildCommand]] as const) {
          if (!cmd) continue; log(`$ ${cmd}`); const r = await sb.exec(cmd, { timeoutMs: 10 * 60_000 });
          log(r.stdout + (r.stderr ? `\n${r.stderr}` : '')); if (r.timedOut) throw new Error(`${label} timed out`);
          if (r.exitCode !== 0) throw new Error(`${label} failed (exit ${r.exitCode})${label === 'install' && /ENOTFOUND|EAI_AGAIN|network|ECONN/i.test(r.stderr + r.stdout) ? ' — the sandbox has no internet; set SANDBOX_NETWORK=egress for builds' : ''}`);
        }
        entries = await collectDir(path.join(workspacesDir(), project.id), cfg.outputDir ?? '.');
      } else {
        const rows = await prisma.projectFile.findMany({ where: { projectId: project.id } }); const prefix = cfg.outputDir ? cfg.outputDir.replace(/\/?$/, '/') : '';
        entries = rows.filter(f => f.path.startsWith(prefix)).map(f => [f.path.slice(prefix.length), Buffer.from(f.content)] as [string, Buffer]);
      }
      const before = entries.length; entries = entries.filter(([p]) => !isEnv(p)); if (entries.length !== before) log(`Skipped ${before - entries.length} .env file(s) — secrets are never deployed from project files`);
      const files = toDeployFiles(entries); await setStatus('UPLOADING'); log(`Deploying ${files.length} files to ${cfg.target}…`);
      const result = await TARGETS[cfg.target]({ files, creds, cfg, slug: slugify(project.name, project.id), log, fetch: c.fetchImpl, pollMs: c.pollMs ?? 2000, aws: c.aws,
        saveConfig: async patch => { await prisma.project.update({ where: { id: project.id }, data: { deployConfig: { ...(project.deployConfig as object), ...patch, target: cfg.target } } }); } });
      log(`✅ Live at ${result.url}`); await flush(); await setStatus('READY', { url: result.url, logs, finishedAt: new Date() });
    } catch (e: any) { log(`❌ ${e.message}`); await flush(); await setStatus('FAILED', { logs, finishedAt: new Date() }); }
  }

  app.get('/projects/:id/deploy-config', { preHandler: c.auth }, async (req) => { const p = await c.projectFor(req, (req.params as any).id, 'VIEWER'); return p.deployConfig ?? null; });
  app.put('/projects/:id/deploy-config', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, (req.params as any).id, 'ADMIN'); const cfg = deployConfigSchema.parse(req.body);
    await prisma.project.update({ where: { id: p.id }, data: { deployConfig: cfg as any } }); await c.audit(p.workspaceId, req.userId, 'deploy.config', { target: cfg.target }); return cfg;
  });
  app.post('/projects/:id/deployments', { preHandler: c.auth }, async (req, reply) => {
    const p = await c.projectFor(req, (req.params as any).id, 'MEMBER'); const body = z.object({ target: deployConfigSchema.shape.target.optional() }).parse(req.body ?? {});
    const saved = p.deployConfig as DeployConfig | null; const target = body.target ?? saved?.target; if (!target) return c.fail(400, 'configure a deploy target first');
    if (!(await getCreds(prisma, c.masterKey, p.workspaceId, target))) return c.fail(400, `${target} is not connected: add credentials in Settings → Integrations`);
    if (await prisma.deployment.findFirst({ where: { projectId: p.id, status: { in: ['QUEUED', 'BUILDING', 'UPLOADING'] }, createdAt: { gt: new Date(Date.now() - 30 * 60_000) } } })) return c.fail(409, 'a deployment is already in progress');
    const d = await prisma.deployment.create({ data: { projectId: p.id, target, createdBy: req.userId } }); await queue.add('deploy', { deploymentId: d.id }, { jobId: d.id });
    await c.audit(p.workspaceId, req.userId, 'deploy.start', { target, id: d.id }); return reply.code(202).send({ id: d.id, status: d.status });
  });
  app.get('/projects/:id/deployments', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, (req.params as any).id, 'VIEWER');
    return (await prisma.deployment.findMany({ where: { projectId: p.id }, orderBy: { createdAt: 'desc' }, take: 30 })).map(({ logs: _l, ...d }) => d);
  });
  app.get('/deployments/:did', { preHandler: c.auth }, async (req) => {
    const d = await prisma.deployment.findUnique({ where: { id: (req.params as any).did } }); if (!d) return c.fail(404, 'not found'); await c.projectFor(req, d.projectId, 'VIEWER'); return d;
  });
  app.get('/projects/:id/deploy/bundle', { preHandler: c.auth }, async (req, reply) => {
    const p = await c.projectFor(req, (req.params as any).id, 'VIEWER'); const rows = await prisma.projectFile.findMany({ where: { projectId: p.id } });
    const pkgRow = rows.find(f => f.path === 'package.json'); let pkg: any; try { pkg = pkgRow && JSON.parse(pkgRow.content); } catch { /* ignore */ }
    const all: Record<string, Uint8Array> = {}; for (const f of rows) if (!isEnv(f.path)) all[f.path] = strToU8(f.content);
    for (const [k, v] of Object.entries(bundleExtras(rows.map(r => r.path), pkg))) all[k] = strToU8(v);
    await c.audit(p.workspaceId, req.userId, 'deploy.bundle', {}); return reply.header('content-type', 'application/zip').header('content-disposition', 'attachment; filename="self-host-bundle.zip"').send(Buffer.from(zipSync(all)));
  });
}
