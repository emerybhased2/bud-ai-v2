import type { FastifyInstance, FastifyRequest } from 'fastify';
import path from 'node:path';
import { z } from 'zod';
import type { Redis } from 'ioredis';
import type { PrismaClient, Role } from '@bloom/db';
import { catalog, getTemplate, planTemplate, type Template } from '@bloom/templates';
import { validateProject, renderValidation } from '@bloom/agent';
import { openWorkspace, syncOut, usedKey, workspacesDir, type WorkspaceFactory } from './workspace.js';
import { keys } from './runner.js';

interface Ctx {
  prisma: PrismaClient; redis: Redis; factory: WorkspaceFactory;
  auth: (req: FastifyRequest) => Promise<void>; projectFor: (req: FastifyRequest, id: string, min: Role) => Promise<{ id: string; workspaceId: string }>;
  fail: (c: number, m: string) => never; audit: (wid: string, uid: string | undefined, a: string, d?: object) => Promise<unknown>;
}

/** Task 33–39: template-based generators. Task 40: project validation. */
export async function registerGeneratorRoutes(app: FastifyInstance, c: Ctx) {
  const { prisma, redis } = c;
  app.get('/templates', { preHandler: c.auth }, async () => catalog());

  /** Apply a template to a project (DB is the source of truth; a live container is kept coherent). */
  async function apply(projectId: string, t: Template, force: boolean) {
    const rows = await prisma.projectFile.findMany({ where: { projectId } });
    const existing: Record<string, string> = Object.fromEntries(rows.map(r => [r.path, r.path === 'package.json' ? r.content : '']));
    const plan = planTemplate(t, existing, { force });
    if (await redis.exists(usedKey(projectId))) { const live = await c.factory(path.join(workspacesDir(), projectId), projectId).catch(() => null); if (live) for (const [p, content] of Object.entries(plan.write)) await live.writeFile(p, content); }
    for (const [p, content] of Object.entries(plan.write)) await prisma.projectFile.upsert({ where: { projectId_path: { projectId, path: p } }, create: { projectId, path: p, content }, update: { content } });
    return plan;
  }
  app.post('/projects/:id/templates/:tid', { preHandler: c.auth }, async (req) => {
    const { id, tid } = req.params as { id: string; tid: string }; const p = await c.projectFor(req, id, 'MEMBER'); const t = getTemplate(tid); if (!t) return c.fail(404, 'unknown template');
    if (await redis.exists(keys.lock(p.id))) return c.fail(409, 'an agent run is active on this project; wait for it to finish');
    const { force } = z.object({ force: z.boolean().default(false) }).parse(req.body ?? {}); const plan = await apply(p.id, t, force);
    await c.audit(p.workspaceId, req.userId, 'template.apply', { template: tid, created: plan.created.length, skipped: plan.skipped.length }); return plan && { created: plan.created, overwritten: plan.overwritten, skipped: plan.skipped };
  });
  /** Used by POST /workspaces/:wid/projects { template } */
  app.decorate('applyTemplate', apply);

  app.post('/projects/:id/validate', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, (req.params as any).id, 'MEMBER'); const { install } = z.object({ install: z.boolean().default(false) }).parse(req.body ?? {});
    if (await redis.exists(keys.lock(p.id))) return c.fail(409, 'an agent run is active on this project; wait for it to finish');
    const sb = await openWorkspace({ prisma, redis, factory: c.factory }, p.id); // runs project code (npm test/build): the Docker driver in production
    const report = await validateProject(sb, { install, timeoutMs: 120_000 });
    await c.audit(p.workspaceId, req.userId, 'project.validate', { ok: report.ok, install }); return { ...report, text: renderValidation(report) };
  });
}
declare module 'fastify' { interface FastifyInstance { applyTemplate(projectId: string, t: Template, force: boolean): Promise<{ created: string[]; overwritten: string[]; skipped: string[] }> } }
