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
/** start a run and collect its SSE event stream until `end`. `onEvent` can react (e.g. approve). */
async function runAndCollect(base: string, token: string, projectId: string, body: any, onEvent?: (ev: string, data: any, runId: string) => Promise<void> | void) {
  const h = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
  const start = await fetch(`${base}/projects/${projectId}/runs`, { method: 'POST', headers: h, body: JSON.stringify({ provider: 'openai', model: 'm', ...body }) });
  if (start.status !== 202) return { status: start.status, text: '', events: [] as { ev: string; data: any }[], runId: '' };
  const { runId, conversationId } = await start.json() as any;
  const res = await fetch(`${base}/runs/${runId}/events`, { headers: h }); const reader = res.body!.getReader(); const dec = new TextDecoder();
  let buf = '', text = ''; const events: { ev: string; data: any }[] = [];
  outer: for (;;) { const { done, value } = await reader.read(); if (done) break; const chunk = dec.decode(value); buf += chunk; text += chunk;
    let i; while ((i = buf.indexOf('\n\n')) >= 0) { const frag = buf.slice(0, i); buf = buf.slice(i + 2); const ev = /^event: (.*)$/m.exec(frag)?.[1]; const d = /^data: (.*)$/m.exec(frag)?.[1];
      if (ev && d) { const data = JSON.parse(d); events.push({ ev, data }); await onEvent?.(ev, data, runId); if (ev === 'end') break outer; } } }
  await reader.cancel().catch(() => {});
  return { status: 202, text, events, runId, conversationId };
}
const reg = async (n: string) => (await j('POST', '/auth/register', undefined, { email: `${n}${sfx}@x.dev`, password: 'password123', name: n })).body;

beforeAll(async () => { app = await buildApp({ prisma, queueName: `q-${Math.random().toString(36).slice(2)}`, masterKey: MASTER, providerFor: () => scripted }); });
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
    await prisma.workspace.update({ where: { id: a.workspaceId }, data: { plan: 'pro' } }); // free plan allows 1 member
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

describe('search', () => {
  it('finds literal and regex matches within a project only', async () => {
    const a = await reg('sa'); const b = await reg('sb'); const p = (await j('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 's' })).body;
    await j('PUT', `/projects/${p.id}/file`, a.token, { path: 'x.ts', content: 'const a = foo(1);\nlet b = Foo.bar;' });
    expect((await j('GET', `/projects/${p.id}/search?q=foo(`, a.token)).body).toEqual([{ path: 'x.ts', line: 1, text: 'const a = foo(1);' }]);
    expect((await j('GET', `/projects/${p.id}/search?q=f%5Bo%5D%2B&regex=1`, a.token)).body).toHaveLength(2);
    expect((await j('GET', `/projects/${p.id}/search?q=(&regex=1`, a.token)).status).toBe(400);
    expect((await j('GET', `/projects/${p.id}/search?q=foo`, b.token)).status).toBe(404);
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
  it('queues a run, streams replayable events, persists files + conversation, meters usage', async () => {
    const a = await reg('ra'); const p = (await j('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'r' })).body;
    await j('PUT', `/workspaces/${a.workspaceId}/provider-keys/openai`, a.token, { apiKey: 'sk-runkey-1234567890' });
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const r = await runAndCollect(base, a.token, p.id, { prompt: 'make index' });
    const names = r.events.map(e => e.ev);
    expect(names).toContain('tool_start'); expect(names).toContain('files_synced'); expect(r.events.at(-1)).toEqual({ ev: 'end', data: { status: 'COMPLETED' } });
    expect(calls.at(-1).key).toBe('sk-runkey-1234567890'); expect(r.text).not.toContain('sk-runkey');
    expect((await j('GET', `/projects/${p.id}/file?path=src/index.js`, a.token)).body.content).toBe('console.log(1)');
    const ws = await prisma.workspace.findUniqueOrThrow({ where: { id: a.workspaceId } }); expect(ws.credits).toBeLessThan(1000);
    expect(await prisma.usageRecord.count({ where: { workspaceId: a.workspaceId } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { workspaceId: a.workspaceId, action: 'agent.write_file' } })).toBe(1);
    // replay: a late subscriber gets the full history
    const replay = await (await fetch(`${base}/runs/${r.runId}/events`, { headers: { authorization: `Bearer ${a.token}` } })).text(); expect(replay).toContain('event: end');
    // conversation persisted, and history is fed to the next run
    const conv = (await j('GET', `/projects/${p.id}/conversation`, a.token)).body; expect(conv.messages.length).toBeGreaterThanOrEqual(4); expect(conv.messages[0]).toEqual({ role: 'user', content: 'make index' });
    const before = calls.length; await runAndCollect(base, a.token, p.id, { prompt: 'now tweak it' });
    expect(calls[before].req.messages[0]).toEqual({ role: 'user', content: 'make index' }); expect(calls[before].req.system).toContain('src/index.js');
    // tenancy on run endpoints
    const other = await reg('rb'); expect((await j('GET', `/runs/${r.runId}/events`, other.token)).status).toBe(404); expect((await j('POST', `/runs/${r.runId}/abort`, other.token)).status).toBe(404);
    await prisma.workspace.update({ where: { id: a.workspaceId }, data: { credits: 0 } });
    expect((await j('POST', `/projects/${p.id}/runs`, a.token, { prompt: 'x', provider: 'openai', model: 'm' })).status).toBe(402);
  });
  it('dangerous command pauses for approval; approve runs it, deny blocks it', async () => {
    const mk = (cmd: string): Provider => { let n = 0; return { id: 'openai', async chat() { return n++ === 0 ? { text: '', stopReason: 'tool_use', usage: { inputTokens: 1, outputTokens: 1 }, toolCalls: [{ id: 'danger1', name: 'run_command', args: { command: cmd } }] } : { text: 'fin', toolCalls: [], stopReason: 'stop', usage: { inputTokens: 1, outputTokens: 1 } }; } }; };
    for (const approve of [true, false]) {
      const ap = await buildApp({ prisma, queueName: `q-${Math.random().toString(36).slice(2)}`, masterKey: MASTER, providerFor: () => mk('git push --force 2>/dev/null; echo ran-it') });
      const a = await reg(`ap${approve}`); const p = (await j('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'ap' })).body;
      await ap.inject({ method: 'PUT', url: `/workspaces/${a.workspaceId}/provider-keys/openai`, headers: { authorization: `Bearer ${a.token}` }, payload: { apiKey: 'sk-approvals-123456' } });
      const base = await ap.listen({ port: 0, host: '127.0.0.1' });
      const r = await runAndCollect(base, a.token, p.id, { prompt: 'x' }, async (ev, data, runId) => { if (ev === 'approval_required') await fetch(`${base}/runs/${runId}/approvals/${data.call.id}`, { method: 'POST', headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ approve }) }); });
      expect(r.events.some(e => e.ev === 'approval_required')).toBe(true);
      const tr = r.events.find(e => e.ev === 'tool_result')!.data;
      if (approve) expect(tr.result).toContain('ran-it'); else { expect(tr.isError).toBe(true); expect(tr.result).toContain('denied'); }
      expect(await prisma.auditLog.count({ where: { workspaceId: a.workspaceId, action: 'agent.approval' } })).toBe(approve ? 1 : 1);
      await ap.close();
    }
  }, 30000);
  it('abort stops a running agent; second concurrent run on the project is rejected', async () => {
    const slow: Provider = { id: 'openai', async chat() { await new Promise(r => setTimeout(r, 150)); return { text: '', stopReason: 'tool_use', usage: { inputTokens: 1, outputTokens: 1 }, toolCalls: [{ id: 'x' + Math.random(), name: 'list_files', args: {} }] }; } };
    const ap = await buildApp({ prisma, queueName: `q-${Math.random().toString(36).slice(2)}`, masterKey: MASTER, providerFor: () => slow });
    const a = await reg('ab'); const p = (await j('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'ab' })).body;
    await ap.inject({ method: 'PUT', url: `/workspaces/${a.workspaceId}/provider-keys/openai`, headers: { authorization: `Bearer ${a.token}` }, payload: { apiKey: 'sk-abort-1234567890' } });
    const base = await ap.listen({ port: 0, host: '127.0.0.1' }); let second = 0;
    const r = await runAndCollect(base, a.token, p.id, { prompt: 'loop', maxSteps: 50 }, async (ev, _d, runId) => {
      if (ev === 'tool_start' && !second) { second = (await fetch(`${base}/projects/${p.id}/runs`, { method: 'POST', headers: { authorization: `Bearer ${a.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'again', provider: 'openai', model: 'm' }) })).status;
        await fetch(`${base}/runs/${runId}/abort`, { method: 'POST', headers: { authorization: `Bearer ${a.token}` } }); } });
    expect(second).toBe(409); expect(r.events.at(-1)).toEqual({ ev: 'end', data: { status: 'ABORTED' } });
    await ap.close();
  }, 30000);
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
    const dockerApp = await buildApp({ prisma, queueName: `q-${Math.random().toString(36).slice(2)}`, masterKey: MASTER, providerFor: () => p, sandboxFactory: dir => new DockerSandbox(dir).start() });
    const a = (await dockerApp.inject({ method: 'POST', url: '/auth/register', payload: { email: `dk${sfx}@x.dev`, password: 'password123' } })).json();
    const h = { authorization: `Bearer ${a.token}` };
    const pr = (await dockerApp.inject({ method: 'POST', url: `/workspaces/${a.workspaceId}/projects`, headers: h, payload: { name: 'd' } })).json();
    await dockerApp.inject({ method: 'PUT', url: `/workspaces/${a.workspaceId}/provider-keys/openai`, headers: h, payload: { apiKey: 'sk-dockerkey-123456' } });
    const addr = await dockerApp.listen({ port: 0, host: '127.0.0.1' });
    const { text } = await runAndCollect(addr, a.token, pr.id, { prompt: 'go' });
    expect(text).toContain('in-container true'); expect(text).toContain('1000'); expect(text).toContain('no-host-fs'); expect(text).toContain('"status":"COMPLETED"');
    expect((await prisma.projectFile.count({ where: { projectId: pr.id, path: 'main.js' } }))).toBe(1);
    await dockerApp.close();
  }, 60000);
});
