import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { PrismaClient } from '@bloom/db';
const root = mkdtempSync(path.join(tmpdir(), 'bloomgen-')); Object.assign(process.env, { NODE_ENV: 'test', GIT_ROOT: path.join(root, 'git'), WORKSPACES_DIR: path.join(root, 'ws') });
const { buildApp } = await import('./app.js'); const prisma = new PrismaClient(); const sfx = Date.now();
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => { app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', queueName: `q-${Math.random()}` }); });
afterAll(async () => { await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@g.dev` } } }); await app.close(); await prisma.$disconnect(); rmSync(root, { recursive: true, force: true }); });
const call = (method: string, url: string, token?: string, payload?: any) => app.inject({ method: method as any, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
const reg = async (n: string) => { const a = (await call('POST', '/auth/register', undefined, { email: `${n}${sfx}@g.dev`, password: 'password123', name: String(sfx) })).json(); await prisma.workspace.update({ where: { id: a.workspaceId }, data: { plan: 'pro' } }); return a; };

describe('generators + validation API', () => {
  it('catalogue, create-from-template, add-ons merge, validate runs the real tests', async () => {
    const a = await reg('a'); const cat = (await call('GET', '/templates', a.token)).json(); expect(cat.map((t: any) => t.id)).toContain('addon-auth'); expect((await call('GET', '/templates')).statusCode).toBe(401);
    expect((await call('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'x', template: 'nope' })).statusCode).toBe(400);
    const p = (await call('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'api', template: 'node-api' })).json();
    const files = (await call('GET', `/projects/${p.id}/files`, a.token)).json().map((f: any) => f.path); expect(files).toEqual(expect.arrayContaining(['package.json', 'src/app.js', 'test/api.test.js']));
    const r1 = (await call('POST', `/projects/${p.id}/templates/addon-auth`, a.token, {})).json(); expect(r1.created).toContain('src/auth.js'); expect(r1.skipped).toEqual([]);
    const r2 = (await call('POST', `/projects/${p.id}/templates/addon-auth`, a.token, {})).json(); expect(r2.created).toEqual([]); expect(r2.skipped).toContain('src/auth.js'); // idempotent, never overwrites
    const base = (await call('POST', `/projects/${p.id}/templates/node-api`, a.token, {})).json(); expect(base.skipped).toContain('src/app.js'); // base needs force
    const v = (await call('POST', `/projects/${p.id}/validate`, a.token, {})).json(); expect(v.ok, v.text).toBe(true); expect(v.checks.find((c: any) => c.id === 'test').status).toBe('pass'); expect(v.text).toContain('PASSED');
    // break it: the validator must notice
    await call('PUT', `/projects/${p.id}/file`, a.token, { path: 'src/app.js', content: 'export const x = ;' });
    const bad = (await call('POST', `/projects/${p.id}/validate`, a.token, {})).json(); expect(bad.ok).toBe(false); expect(bad.checks.find((c: any) => c.id === 'js-syntax').status).toBe('fail');
  }, 180000);
  it('tenancy and roles', async () => {
    const a = await reg('t1'), o = await reg('t2'); const p = (await call('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'secret', template: 'static-site' })).json();
    expect((await call('POST', `/projects/${p.id}/templates/addon-auth`, o.token, {})).statusCode).toBe(404); expect((await call('POST', `/projects/${p.id}/validate`, o.token, {})).statusCode).toBe(404);
    await call('POST', `/workspaces/${a.workspaceId}/members`, a.token, { email: `t2${sfx}@g.dev`, role: 'VIEWER' });
    expect((await call('POST', `/projects/${p.id}/templates/addon-auth`, o.token, {})).statusCode).toBe(403); expect((await call('POST', `/projects/${p.id}/validate`, o.token, {})).statusCode).toBe(403);
    expect((await call('POST', `/projects/${p.id}/templates/ghost`, a.token, {})).statusCode).toBe(404);
  }, 60000);
});
