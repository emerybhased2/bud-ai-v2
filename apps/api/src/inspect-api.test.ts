import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { PrismaClient } from '@bloom/db';
import { chromiumPath } from './inspect.js';
import { dockerAvailable } from '@bloom/sandbox'; import { execSync } from 'node:child_process';

const root = mkdtempSync(path.join(tmpdir(), 'bloominsp-')); Object.assign(process.env, { NODE_ENV: 'test', GIT_ROOT: path.join(root, 'git'), WORKSPACES_DIR: path.join(root, 'ws') });
const { buildApp } = await import('./app.js'); const prisma = new PrismaClient(); const sfx = Date.now();
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => { app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', queueName: `q-${Math.random()}` }); });
afterAll(async () => { await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@i.dev` } } }); await app.close(); await prisma.$disconnect(); rmSync(root, { recursive: true, force: true }); });
const call = (method: string, url: string, token?: string, payload?: any) => app.inject({ method: method as any, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
const reg = async (n: string) => (await call('POST', '/auth/register', undefined, { email: `${n}${sfx}@i.dev`, password: 'password123', name: String(sfx) })).json();

describe.skipIf(!chromiumPath())('preview inspection API', () => {
  it('inspect + screenshot of a project, with tenancy and role checks', async () => {
    const a = await reg('a'), o = await reg('o'); await prisma.workspace.update({ where: { id: a.workspaceId }, data: { plan: 'pro' } });
    const p = (await call('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'inspectme' })).json();
    await call('PUT', `/projects/${p.id}/file`, a.token, { path: 'index.html', content: '<title>API page</title><h1>seen by api</h1><script src=app.js></script>' });
    await call('PUT', `/projects/${p.id}/file`, a.token, { path: 'app.js', content: 'undefinedFunction()' });
    const r = await call('POST', `/projects/${p.id}/inspect`, a.token, { width: 390, height: 700 }); expect(r.statusCode).toBe(200); const j = r.json();
    expect(j.title).toBe('API page'); expect(j.text).toContain('seen by api'); expect(j.pageErrors.join()).toContain('undefinedFunction'); expect(j.report).toContain('Uncaught JS errors'); expect(j.screenshot).toBeUndefined();
    const s = await call('POST', `/projects/${p.id}/screenshot`, a.token, {}); expect(s.statusCode).toBe(200); expect(s.headers['content-type']).toBe('image/png'); expect(s.rawPayload.subarray(1, 4).toString()).toBe('PNG');
    expect((await call('POST', `/projects/${p.id}/inspect`, o.token, {})).statusCode).toBe(404); expect((await call('POST', `/projects/${p.id}/inspect`, undefined, {})).statusCode).toBe(401);
    const lv = await call('POST', `/projects/${p.id}/inspect`, a.token, { mode: 'live' }); expect(lv.statusCode).toBe(400); expect(lv.json().error).toContain('docker'); // process driver: live needs Docker
    expect((await call('POST', `/projects/${p.id}/inspect`, a.token, { width: 99999 })).statusCode).toBe(400);
    await call('POST', `/workspaces/${a.workspaceId}/members`, a.token, { email: `o${sfx}@i.dev`, role: 'VIEWER' }); expect((await call('POST', `/projects/${p.id}/inspect`, o.token, {})).statusCode).toBe(403); // runs project JS => MEMBER+
  }, 90000);
});

const dockerUp = await dockerAvailable().catch(() => false);
describe.skipIf(!chromiumPath() || !dockerUp)('live inspection inside the Docker workspace', () => {
  it('browses a dev server running in the project container by its internal address', async () => {
    process.env.SANDBOX_DRIVER = 'docker'; process.env.SANDBOX_NETWORK = 'internal';
    const app2 = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', queueName: `q-${Math.random()}`, reapIntervalMs: 0 }); let pid = '';
    try {
      const a = await (async () => (await app2.inject({ method: 'POST', url: '/auth/register', payload: { email: `d${sfx}@i.dev`, password: 'password123', name: String(sfx) } })).json())(); const h = { authorization: `Bearer ${a.token}` };
      const p = (await app2.inject({ method: 'POST', url: `/workspaces/${a.workspaceId}/projects`, headers: h, payload: { name: 'live' } })).json(); pid = p.id;
      const { openWorkspace } = await import('./workspace.js'); const { Redis } = await import('ioredis'); const redis = new Redis(process.env.REDIS_URL ?? 'redis://localhost:6379');
      const { DockerSandbox } = await import('@bloom/sandbox'); const ws = await openWorkspace({ prisma, redis, factory: async (dir: string, id: string) => new DockerSandbox(dir, { name: `bloom-p-${id}`, network: 'internal' }).start() as any }, p.id);
      await ws.exec(`(nohup node -e 'require("http").createServer((q,s)=>{s.setHeader("content-type","text/html");s.end("<title>In container</title><h1>container-ok</h1>")}).listen(3000,"0.0.0.0")' >/tmp/s.log 2>&1 &); sleep 1.5`, { timeoutMs: 10000 });
      const r = await app2.inject({ method: 'POST', url: `/projects/${p.id}/inspect`, headers: h, payload: { mode: 'live', port: 3000 } }); expect(r.statusCode).toBe(200); expect(r.json().title).toBe('In container'); expect(r.json().text).toContain('container-ok');
      redis.disconnect();
    } finally { delete process.env.SANDBOX_DRIVER; if (pid) try { execSync(`docker rm -f bloom-p-${pid}`, { stdio: 'ignore' }); } catch {} await app2.close(); }
  }, 120000);
});
