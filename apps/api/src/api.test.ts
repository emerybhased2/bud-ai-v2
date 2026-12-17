import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@bloom/db';
import type { Provider } from '@bloom/ai';
import { buildApp } from './app.js';
import { DockerSandbox, dockerAvailable } from '@bloom/sandbox';

const prisma = new PrismaClient();
const MASTER = 'test-master-key-1234567890';
const calls: any[] = [];
const scripted: Provider = { id: 'openai', async chat(req, o) {
  calls.push({ req, key: o.apiKey });
  const hasTool = req.messages.some(m => m.role === 'tool');
  if (!hasTool) return { text: 'writing', stopReason: 'tool_use', usage: { inputTokens: 1500, outputTokens: 600 }, toolCalls: [{ id: 't1', name: 'write_file', args: { path: 'src/index.js', content: 'console.log(1)' } }] };
  return { text: 'all done', toolCalls: [], stopReason: 'stop', usage: { inputTokens: 100, outputTokens: 10 } };
} };
let app: Awaited<ReturnType<typeof buildApp>>;
const sfx = Date.now();
const j = async (method: string, url: string, token?: string, body?: any) => {
  const r = await app.inject({ method: method as any, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload: body });
  return { status: r.statusCode, body: r.body ? (r.headers['content-type']?.toString().includes('json') ? r.json() : r.body) : null };
};
const reg = async (n: string) => (await j('POST', '/auth/register', undefined, { email: `${n}${sfx}@x.dev`, password: 'password123', name: n })).body;

beforeAll(async () => { app = await buildApp({ prisma, masterKey: MASTER, providerFor: () => scripted }); });
afterAll(async () => { await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@x.dev` } } }); await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await app.close(); await prisma.$disconnect(); });

describe('auth', () => {
  it('registers, rejects duplicates, logs in, rejects bad password, requires token', async () => {
    const a = await reg('alice');
    expect(a.token).toBeTruthy();
    expect((await j('POST', '/auth/register', undefined, { email: `alice${sfx}@x.dev`, password: 'password123' })).status).toBe(409);
    expect((await j('POST', '/auth/login', undefined, { email: `alice${sfx}@x.dev`, password: 'wrong-password' })).status).toBe(401);
    const l = await j('POST', '/auth/login', undefined, { email: `alice${sfx}@x.dev`, password: 'password123' });
    expect(l.status).toBe(200);
    expect((await j('GET', '/me')).status).toBe(401);
    const me = await j('GET', '/me', l.body.token); expect(me.body.workspaces[0].role).toBe('OWNER');
    expect((await j('POST', '/auth/register', undefined, { email: 'bad', password: 'x' })).status).toBe(400);
    await j('POST', '/auth/logout', l.body.token); expect((await j('GET', '/me', l.body.token)).status).toBe(401);
  });
  it('stores password hashed', async () => { const u = await prisma.user.findUnique({ where: { email: `alice${sfx}@x.dev` } }); expect(u!.passwordHash).toMatch(/^scrypt\$/); expect(u!.passwordHash).not.toContain('password123'); });
});

describe('tenancy + roles', () => {
  it('isolates workspaces and enforces roles', async () => {
    const a = await reg('ta'), b = await reg('tb'), v = await reg('tv');
    const p = (await j('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'p1' })).body;
    // other tenant: 404, not 403 (no existence leak)
    expect((await j('GET', `/projects/${p.id}/files`, b.token)).status).toBe(404);
    expect((await j('GET', `/workspaces/${a.workspaceId}/projects`, b.token)).status).toBe(404);
    expect((await j('PUT', `/projects/${p.id}/file`, b.token, { path: 'x', content: 'y' })).status).toBe(404);
    // viewer can read, cannot write or delete
    expect((await j('POST', `/workspaces/${a.workspaceId}/members`, a.token, { email: `tv${sfx}@x.dev`, role: 'VIEWER' })).status).toBe(200);
    expect((await j('GET', `/projects/${p.id}/files`, v.token)).status).toBe(200);
    expect((await j('PUT', `/projects/${p.id}/file`, v.token, { path: 'x', content: 'y' })).status).toBe(403);
    expect((await j('DELETE', `/projects/${p.id}`, v.token)).status).toBe(403);
    expect((await j('PUT', `/workspaces/${a.workspaceId}/provider-keys/openai`, v.token, { apiKey: 'sk-12345678' })).status).toBe(403);
    // viewer cannot add members
    expect((await j('POST', `/workspaces/${a.workspaceId}/members`, v.token, { email: `tb${sfx}@x.dev`, role: 'ADMIN' })).status).toBe(403);
  });
});

describe('files + checkpoints', () => {
  it('CRUD, traversal rejection, checkpoint restore', async () => {
    const a = await reg('fa'); const p = (await j('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'f' })).body;
    expect((await j('PUT', `/projects/${p.id}/file`, a.token, { path: 'a.txt', content: 'one' })).status).toBe(200);
    expect((await j('PUT', `/projects/${p.id}/file`, a.token, { path: '../evil', content: 'x' })).status).toBe(400);
    expect((await j('PUT', `/projects/${p.id}/file`, a.token, { path: '/abs', content: 'x' })).status).toBe(400);
    const cp = (await j('POST', `/projects/${p.id}/checkpoints`, a.token, { label: 'v1' })).body;
    await j('PUT', `/projects/${p.id}/file`, a.token, { path: 'a.txt', content: 'two' });
    await j('PUT', `/projects/${p.id}/file`, a.token, { path: 'b.txt', content: 'new' });
    expect((await j('POST', `/projects/${p.id}/checkpoints/${cp.id}/restore`, a.token)).status).toBe(200);
    expect((await j('GET', `/projects/${p.id}/file?path=a.txt`, a.token)).body.content).toBe('one');
    expect((await j('GET', `/projects/${p.id}/file?path=b.txt`, a.token)).status).toBe(404);
  });
});

describe('provider keys + agent runs', () => {
  it('encrypts keys at rest and never returns them', async () => {
    const a = await reg('ka');
    const r = await j('PUT', `/workspaces/${a.workspaceId}/provider-keys/openai`, a.token, { apiKey: 'sk-supersecretvalue9999' });
    expect(r.body.hint).toBe('…9999');
    const row = await prisma.providerKey.findFirstOrThrow({ where: { workspaceId: a.workspaceId } });
    expect(row.encrypted).not.toContain('supersecret');
    expect(JSON.stringify((await j('GET', `/workspaces/${a.workspaceId}/provider-keys`, a.token)).body)).not.toContain('supersecret');
  });
  it('rejects run without key', async () => {
    const a = await reg('na'); const p = (await j('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'n' })).body;
    expect((await j('POST', `/projects/${p.id}/runs`, a.token, { prompt: 'x', provider: 'openai', model: 'm' })).status).toBe(400);
  });
  it('runs the agent over SSE, persists files, meters usage', async () => {
    const a = await reg('ra'); const p = (await j('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'r' })).body;
    await j('PUT', `/workspaces/${a.workspaceId}/provider-keys/openai`, a.token, { apiKey: 'sk-runkey-1234567890' });
    const server = await app.listen({ port: 0, host: '127.0.0.1' });
    const res = await fetch(`${server}/projects/${p.id}/runs`, { method: 'POST', headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'make index', provider: 'openai', model: 'm' }) });
    const text = await res.text();
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(text).toContain('event: tool_start'); expect(text).toContain('event: files_synced'); expect(text).toContain('"status":"COMPLETED"');
    expect(calls.at(-1).key).toBe('sk-runkey-1234567890'); // decrypted for the call
    expect(text).not.toContain('sk-runkey');
    expect((await j('GET', `/projects/${p.id}/file?path=src/index.js`, a.token)).body.content).toBe('console.log(1)');
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } });
    expect(ws.credits).toBeLessThan(1000);
    expect(await prisma.usageRecord.count({ where: { workspaceId: a.workspaceId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { workspaceId: a.workspaceId, action: 'agent.write_file' } })).toBe(1);
    await prisma.workspace.update({ where: { id: a.workspaceId }, data: { credits: 0 } });
    expect((await j('POST', `/projects/${p.id}/runs`, a.token, { prompt: 'x', provider: 'openai', model: 'm' })).status).toBe(402);
  });
});

const dockerUp = await dockerAvailable().catch(() => false);
(dockerUp ? describe : describe.skip)('agent runs in Docker sandbox', () => {
  it('executes agent commands inside a container, isolated from the host', async () => {
    let steps = 0;
    const p: Provider = { id: 'openai', async chat() {
      const s = steps++;
      const tc = (name: string, args: any) => ({ text: '', stopReason: 'tool_use' as const, usage: { inputTokens: 10, outputTokens: 5 }, toolCalls: [{ id: `c${s}`, name, args }] });
      if (s === 0) return tc('write_file', { path: 'main.js', content: 'console.log("in-container", require("os").hostname() !== "" )' });
      if (s === 1) return tc('run_command', { command: 'node main.js && id -u && (ls /home/user || echo no-host-fs)' });
      return { text: 'ok', toolCalls: [], stopReason: 'stop' as const, usage: { inputTokens: 1, outputTokens: 1 } };
    } };
    const dockerApp = await buildApp({ prisma, masterKey: MASTER, providerFor: () => p, sandboxFactory: dir => new DockerSandbox(dir).start() });
    const a = (await dockerApp.inject({ method: 'POST', url: '/auth/register', payload: { email: `dk${sfx}@x.dev`, password: 'password123' } })).json();
    const h = { authorization: `Bearer ${a.token}` };
    const pr = (await dockerApp.inject({ method: 'POST', url: `/workspaces/${a.workspaceId}/projects`, headers: h, payload: { name: 'd' } })).json();
    await dockerApp.inject({ method: 'PUT', url: `/workspaces/${a.workspaceId}/provider-keys/openai`, headers: h, payload: { apiKey: 'sk-dockerkey-123456' } });
    const addr = await dockerApp.listen({ port: 0, host: '127.0.0.1' });
    const res = await fetch(`${addr}/projects/${pr.id}/runs`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'go', provider: 'openai', model: 'm' }) });
    const text = await res.text();
    expect(text).toContain('in-container true'); expect(text).toContain('1000'); expect(text).toContain('no-host-fs'); expect(text).toContain('"status":"COMPLETED"');
    expect((await prisma.projectFile.count({ where: { projectId: pr.id, path: 'main.js' } }))).toBe(1);
    await dockerApp.close();
  }, 60000);
});
