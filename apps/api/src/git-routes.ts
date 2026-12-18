import type { FastifyInstance, FastifyRequest } from 'fastify';
import { zipSync, strToU8 } from 'fflate';
import path from 'node:path';
import { z } from 'zod';
import type { Redis } from 'ioredis';
import type { PrismaClient, Role } from '@bloom/db';
import { ProcessSandbox } from '@bloom/sandbox';
import { ProjectGit, GitError, validBranch } from './git.js';
import { syncIn, syncOut, workspacesDir } from './workspace.js';
import { getCreds, GITHUB_API, GITHUB_GIT } from './integrations.js';
import { keys } from './runner.js';

interface Ctx {
  prisma: PrismaClient; redis: Redis; masterKey: string; fetchImpl: typeof fetch;
  auth: (req: FastifyRequest) => Promise<void>; projectFor: (req: FastifyRequest, id: string, min: Role) => Promise<{ id: string; workspaceId: string; name: string; githubRepo: string | null; githubBranch: string | null }>;
  requireRole: (uid: string, wid: string, min: Role) => Promise<unknown>; fail: (c: number, m: string) => never;
  audit: (wid: string, uid: string | undefined, a: string, d?: object) => Promise<unknown>;
}
const repoRe = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

export async function registerGitRoutes(app: FastifyInstance, c: Ctx) {
  const { prisma, redis } = c;
  /** DB -> worktree, run git, (worktree -> DB if the op can change files), persist the repo. */
  async function withGit<T>(projectId: string, mutating: boolean, fn: (g: ProjectGit) => Promise<T>): Promise<T> {
    if (mutating && (await redis.exists(keys.lock(projectId)))) return c.fail(409, 'an agent run is active on this project; wait for it to finish');
    const sb = await new ProcessSandbox(path.join(workspacesDir(), projectId)).init(); // host-side file access only; git never runs project code
    await syncIn(prisma, projectId, sb);
    const g = await new ProjectGit(prisma, projectId, sb.root).ensure();
    try { const r = await fn(g); if (mutating) { await syncOut(prisma, projectId, sb); await g.persist(); } return r; }
    catch (e) { if (e instanceof GitError) return c.fail(e.code === 409 ? 409 : 400, e.message); throw e; }
  }
  const author = async (uid: string) => { const u = await prisma.user.findUniqueOrThrow({ where: { id: uid } }); return { name: u.name ?? u.email.split('@')[0], email: u.email }; };
  const P = (req: FastifyRequest) => (req.params as any).id as string;

  app.get('/projects/:id', { preHandler: c.auth }, async (req) => { const p = await c.projectFor(req, P(req), 'VIEWER'); return { id: p.id, name: p.name, githubRepo: p.githubRepo, githubBranch: p.githubBranch }; });
  app.get('/projects/:id/git/status', { preHandler: c.auth }, async (req) => { const p = await c.projectFor(req, P(req), 'VIEWER'); return withGit(p.id, false, g => g.status()); });
  app.get('/projects/:id/git/log', { preHandler: c.auth }, async (req) => { const p = await c.projectFor(req, P(req), 'VIEWER'); return withGit(p.id, false, g => g.log(50)); });
  app.get('/projects/:id/git/diff', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'VIEWER'); const q = z.object({ path: z.string().max(300).optional(), sha: z.string().optional() }).parse(req.query);
    if (q.path && (q.path.startsWith('/') || q.path.split('/').includes('..'))) return c.fail(400, 'invalid path');
    return { diff: await withGit(p.id, false, g => g.diff(q)) };
  });
  app.post('/projects/:id/git/commit', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'MEMBER'); const { message } = z.object({ message: z.string().min(1).max(2000) }).parse(req.body);
    const sha = await withGit(p.id, true, async g => g.commit(message, await author(req.userId!))); await c.audit(p.workspaceId, req.userId, 'git.commit', { sha }); return { sha };
  });
  app.get('/projects/:id/git/branches', { preHandler: c.auth }, async (req) => { const p = await c.projectFor(req, P(req), 'VIEWER'); return withGit(p.id, false, g => g.branches()); });
  app.post('/projects/:id/git/branches', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'MEMBER'); const b = z.object({ name: z.string().max(100), checkout: z.boolean().default(true) }).parse(req.body);
    await withGit(p.id, true, g => g.createBranch(b.name, b.checkout)); return { ok: true };
  });
  app.post('/projects/:id/git/checkout', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'MEMBER'); const b = z.object({ branch: z.string().max(100), force: z.boolean().default(false) }).parse(req.body);
    await withGit(p.id, true, g => g.checkout(b.branch, b.force)); await c.audit(p.workspaceId, req.userId, 'git.checkout', b); return { ok: true };
  });
  app.delete('/projects/:id/git/branches/:name', { preHandler: c.auth }, async (req) => { const p = await c.projectFor(req, P(req), 'MEMBER'); await withGit(p.id, true, g => g.deleteBranch((req.params as any).name)); return { ok: true }; });
  app.post('/projects/:id/git/merge', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'MEMBER'); const { branch } = z.object({ branch: z.string().max(100) }).parse(req.body);
    await withGit(p.id, true, async g => g.merge(branch, await author(req.userId!))); await c.audit(p.workspaceId, req.userId, 'git.merge', { branch }); return { ok: true };
  });
  app.post('/projects/:id/git/discard', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'MEMBER'); const { path: fp } = z.object({ path: z.string().max(300) }).parse(req.body);
    if (fp.startsWith('/') || fp.split('/').includes('..')) return c.fail(400, 'invalid path');
    await withGit(p.id, true, g => g.discardFile(fp)); return { ok: true };
  });

  // ---- ZIP export
  app.get('/projects/:id/export.zip', { preHandler: c.auth }, async (req, reply) => {
    const p = await c.projectFor(req, P(req), 'VIEWER');
    const files = await prisma.projectFile.findMany({ where: { projectId: p.id } });
    const zip = zipSync(Object.fromEntries(files.map(f => [f.path, strToU8(f.content)])), { level: 6 });
    await c.audit(p.workspaceId, req.userId, 'project.export', { files: files.length });
    return reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${p.name.replace(/[^\w.-]+/g, '_').slice(0, 60) || 'project'}.zip"`).send(Buffer.from(zip));
  });

  // ---- GitHub sync
  const gh = async (token: string, method: string, url: string, body?: unknown) => {
    const r = await c.fetchImpl(`${GITHUB_API()}${url}`, { method, headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'bloom', ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j: any = await r.json().catch(() => ({})); if (!r.ok) return c.fail(r.status === 404 ? 404 : 502, `GitHub: ${j.message ?? r.status}`); return j;
  };
  const token = async (wid: string) => (await getCreds<{ token: string }>(prisma, c.masterKey, wid, 'github'))?.token ?? c.fail(400, 'connect GitHub in Settings → Integrations first');
  const remoteUrl = (repo: string) => `${GITHUB_GIT()}/${repo}.git`;

  app.put('/projects/:id/github', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'ADMIN'); const b = z.object({ repo: z.string().regex(repoRe).optional(), create: z.string().regex(/^[A-Za-z0-9_.-]{1,100}$/).optional(), private: z.boolean().default(true), branch: z.string().max(100).default('main') }).parse(req.body);
    if (!validBranch(b.branch)) return c.fail(400, 'invalid branch name'); const t = await token(p.workspaceId); let repo = b.repo;
    if (b.create) { const r = await gh(t, 'POST', '/user/repos', { name: b.create, private: b.private, description: `Created by Bloom` }); repo = r.full_name; }
    if (!repo) return c.fail(400, 'provide repo or create');
    await prisma.project.update({ where: { id: p.id }, data: { githubRepo: repo, githubBranch: b.branch } }); await c.audit(p.workspaceId, req.userId, 'github.link', { repo }); return { repo, branch: b.branch };
  });
  app.post('/projects/:id/git/push', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'MEMBER'); if (!p.githubRepo) return c.fail(400, 'link a GitHub repository first');
    const { force } = z.object({ force: z.boolean().default(false) }).parse(req.body ?? {}); const t = await token(p.workspaceId);
    await withGit(p.id, false, async g => { const branch = p.githubBranch ?? 'main'; const cur = await g.currentBranch(); await g.push(remoteUrl(p.githubRepo!), cur === branch ? branch : cur, t, force); });
    await c.audit(p.workspaceId, req.userId, 'github.push', { repo: p.githubRepo, force }); return { ok: true, repo: p.githubRepo };
  });
  app.post('/projects/:id/git/pull', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'MEMBER'); if (!p.githubRepo) return c.fail(400, 'link a GitHub repository first'); const t = await token(p.workspaceId);
    await withGit(p.id, true, async g => { const branch = await g.currentBranch(); if (!(await g.status()).clean) throw new GitError('commit or discard local changes before pulling'); await g.fetch(remoteUrl(p.githubRepo!), branch, t); await g.fastForward(branch); });
    await c.audit(p.workspaceId, req.userId, 'github.pull', { repo: p.githubRepo }); return { ok: true };
  });
  app.post('/projects/:id/github/pr', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, P(req), 'MEMBER'); if (!p.githubRepo) return c.fail(400, 'link a GitHub repository first');
    const b = z.object({ title: z.string().min(1).max(250), body: z.string().max(10000).optional(), head: z.string().max(100), base: z.string().max(100).default('main') }).parse(req.body);
    if (!validBranch(b.head) || !validBranch(b.base)) return c.fail(400, 'invalid branch');
    const pr = await gh(await token(p.workspaceId), 'POST', `/repos/${p.githubRepo}/pulls`, b); await c.audit(p.workspaceId, req.userId, 'github.pr', { number: pr.number }); return { url: pr.html_url, number: pr.number };
  });
  app.post('/workspaces/:wid/projects/import-github', { preHandler: c.auth }, async (req, reply) => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER');
    const b = z.object({ repo: z.string().regex(repoRe), branch: z.string().max(100).default('main'), name: z.string().min(1).max(100).optional() }).parse(req.body); if (!validBranch(b.branch)) return c.fail(400, 'invalid branch name');
    const t = await token(wid); const p = await prisma.project.create({ data: { workspaceId: wid, name: b.name ?? b.repo.split('/')[1], githubRepo: b.repo, githubBranch: b.branch } });
    try {
      const sb = await new ProcessSandbox(path.join(workspacesDir(), p.id)).init(); const g = await new ProjectGit(prisma, p.id, sb.root).ensure();
      await g.fetch(remoteUrl(b.repo), b.branch, t); await g.checkoutRemote(b.branch);
      await prisma.projectFile.deleteMany({ where: { projectId: p.id } }); await sb.writeFile('.bloom-synced', 'import'); const r = await syncOut(prisma, p.id, sb); await g.persist();
      await c.audit(wid, req.userId, 'github.import', { repo: b.repo, files: r.changed.length }); return reply.code(201).send({ id: p.id, name: p.name, files: r.changed.length });
    } catch (e: any) { await prisma.project.delete({ where: { id: p.id } }); return c.fail(e instanceof GitError ? 400 : 500, e.message.replace(t, '[REDACTED]')); }
  });
}
