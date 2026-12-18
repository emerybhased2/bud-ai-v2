import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@bloom/db';
import { buildApp } from './app.js';

/** Task 58: sweep every id-bearing route as (a) anonymous, (b) an outsider from another workspace, (c) a VIEWER of the owning workspace.
 *  Nothing may succeed except what each role is allowed to do. A 400 from body validation is tolerated for outsiders (no data is exposed or changed). */
const prisma = new PrismaClient(); const sfx = Date.now(); let app: Awaited<ReturnType<typeof buildApp>>;
const call = (method: string, url: string, token?: string, payload?: any) => app.inject({ method: method as any, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
const reg = async (n: string) => (await call('POST', '/auth/register', undefined, { email: `${n}${sfx}@t.dev`, password: 'password123', name: String(sfx) })).json();
const ROUTES: [string, string, any?][] = [
  ['GET', '/projects/:p'], ['PATCH', '/projects/:p', { name: 'renamed' }], ['DELETE', '/projects/:p'], ['GET', '/projects/:p/files'], ['GET', '/projects/:p/file?path=index.html'], ['PUT', '/projects/:p/file', { path: 'a.txt', content: 'x' }], ['DELETE', '/projects/:p/file?path=index.html'],
  ['GET', '/projects/:p/checkpoints'], ['POST', '/projects/:p/checkpoints', { label: 'x' }], ['GET', '/projects/:p/conversation'], ['GET', '/projects/:p/export.zip'], ['GET', '/projects/:p/search?q=a'],
  ['GET', '/projects/:p/git/status'], ['GET', '/projects/:p/git/log'], ['POST', '/projects/:p/git/commit', { message: 'x' }], ['POST', '/projects/:p/git/branches', { name: 'b' }], ['POST', '/projects/:p/git/push', {}],
  ['GET', '/projects/:p/deploy-config'], ['PUT', '/projects/:p/deploy-config', { target: 'self-host' }], ['GET', '/projects/:p/deployments'], ['GET', '/projects/:p/deploy/bundle'],
  ['POST', '/projects/:p/runs', { prompt: 'x', provider: 'openai', model: 'm' }], ['POST', '/projects/:p/validate', {}], ['POST', '/projects/:p/templates/addon-auth', {}], ['POST', '/projects/:p/terminal-ticket', {}], ['POST', '/projects/:p/preview', {}], ['POST', '/projects/:p/inspect', {}],
  ['GET', '/workspaces/:w/projects'], ['POST', '/workspaces/:w/projects', { name: 'n', prompt: 'x' }], ['GET', '/workspaces/:w/members'], ['POST', '/workspaces/:w/members', { email: 'z@t.dev', role: 'MEMBER' }], ['GET', '/workspaces/:w/audit'], ['GET', '/workspaces/:w/usage'],
  ['GET', '/workspaces/:w/provider-keys'], ['PUT', '/workspaces/:w/provider-keys/openai', { apiKey: 'sk-test-1234567890' }], ['GET', '/workspaces/:w/integrations'], ['PUT', '/workspaces/:w/integrations/github', { token: 'ghp_x' }],
  ['GET', '/workspaces/:w/skills'], ['POST', '/workspaces/:w/skills', { name: 's', description: 'd', instructions: 'i' }], ['GET', '/workspaces/:w/memories'], ['POST', '/workspaces/:w/memories', { content: 'c' }], ['GET', '/workspaces/:w/automations'], ['POST', '/workspaces/:w/automations', { name: 'a', prompt: 'p', provider: 'openai', model: 'm', cron: '0 * * * *' }],
  ['GET', '/workspaces/:w/machines'], ['POST', '/workspaces/:w/machines/pair-code', {}], ['GET', '/workspaces/:w/channels'], ['POST', '/workspaces/:w/channels/link-code', { kind: 'telegram' }], ['GET', '/workspaces/:w/worker/tasks'], ['POST', '/workspaces/:w/worker/tasks', { prompt: 'x', provider: 'openai', model: 'm' }],
  ['GET', '/worker/tasks/:t'], ['POST', '/worker/tasks/:t/abort'], ['GET', '/worker/tasks/:t/artifacts/0'], ['GET', '/runs/:r'], ['POST', '/runs/:r/abort'],
];
const MUTATING = (m: string) => m !== 'GET';
let owner: any, outsider: any, viewer: any, ids: Record<string, string> = {};
const fill = (u: string) => u.replace(':p', ids.p).replace(':w', owner.workspaceId).replace(':t', ids.t).replace(':r', ids.r);
beforeAll(async () => {
  app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', queueName: `q-${Math.random()}`, inlineWorker: false } as any);
  owner = await reg('own'); outsider = await reg('out'); viewer = await reg('view');
  await prisma.workspace.update({ where: { id: owner.workspaceId }, data: { plan: 'pro' } });
  await call('POST', `/workspaces/${owner.workspaceId}/members`, owner.token, { email: `view${sfx}@t.dev`, role: 'VIEWER' });
  ids.p = (await call('POST', `/workspaces/${owner.workspaceId}/projects`, owner.token, { name: 'secret-project' })).json().id;
  const t = await prisma.workerTask.create({ data: { workspaceId: owner.workspaceId, userId: owner.user.id, title: 't', prompt: 'p', provider: 'openai', model: 'm' } as any }); ids.t = t.id;
  const run = await prisma.agentRun.create({ data: { projectId: ids.p, userId: owner.user.id, prompt: 'p', model: 'm' } as any }).catch(() => null); ids.r = run?.id ?? 'x';
}, 60000);
afterAll(async () => { await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@t.dev` } } }); await app.close(); await prisma.$disconnect(); });

describe('tenant isolation sweep', () => {
  it('anonymous callers get 401 everywhere', async () => { for (const [m, u, b] of ROUTES) expect((await call(m, fill(u), undefined, b)).statusCode, `${m} ${u}`).toBe(401); });
  it('an outsider (other workspace) never succeeds and never learns the project exists', async () => {
    for (const [m, u, b] of ROUTES) { const r = await call(m, fill(u), outsider.token, b); expect([400, 403, 404], `${m} ${u} -> ${r.statusCode} ${r.body.slice(0, 100)}`).toContain(r.statusCode); if (r.statusCode !== 400) expect(r.body, `${m} ${u}`).not.toContain('secret-project'); }
    expect((await prisma.project.findUnique({ where: { id: ids.p } }))!.name).toBe('secret-project');
  });
  it('a VIEWER can read but cannot mutate', async () => {
    const OWNER_ONLY_READS = ['/provider-keys', '/integrations', '/audit', '/machines', '/automations']; // reads that need more than VIEWER or hold secrets. (501 = docker-only features in this non-docker test; preview/inspect are deliberately VIEWER-readable.)
    for (const [m, u, b] of ROUTES) { const r = await call(m, fill(u), viewer.token, b); if (MUTATING(m)) expect([400, 403, 404, 409, 501], `${m} ${u} -> ${r.statusCode}`).toContain(r.statusCode); else if (OWNER_ONLY_READS.some(s => u.includes(s)) && r.statusCode === 200) expect(r.body).not.toMatch(/sk-test|ghp_/); }
    expect((await call('GET', `/projects/${ids.p}`, viewer.token)).statusCode).toBe(200);
  });
  it('secrets are never returned by any read', async () => {
    await call('PUT', `/workspaces/${owner.workspaceId}/provider-keys/openai`, owner.token, { apiKey: 'sk-test-SECRETVALUE-9999' });
    for (const u of ['/provider-keys', '/integrations', '/audit', '/usage']) { const r = await call('GET', `/workspaces/${owner.workspaceId}${u}`, owner.token); expect(r.body).not.toContain('SECRETVALUE'); }
  });
});
