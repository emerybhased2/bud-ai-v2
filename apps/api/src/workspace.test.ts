import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { execFileSync } from 'node:child_process';
import WebSocket from 'ws';
import { PrismaClient } from '@bloom/db';
import { dockerAvailable } from '@bloom/sandbox';
import type { Provider } from '@bloom/ai';
import { buildApp } from './app.js';
import { reapIdleWorkspaces } from './workspace-routes.js';
import { syncOut, usedKey } from './workspace.js';

const prisma = new PrismaClient(); const sfx = Date.now(); const MASTER = 'test-master-key-1234567890';
process.env.WORKSPACES_DIR = mkdtempSync(path.join(tmpdir(), 'bloomws-'));
const dockerUp = await dockerAvailable().catch(() => false);
afterAll(async () => { await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@w.dev` } } }); await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.$disconnect(); });

async function setup(app: any, provider = 'openai') {
  const a = (await app.inject({ method: 'POST', url: '/auth/register', payload: { email: `u${Math.random().toString(36).slice(2)}${sfx}@w.dev`, password: 'password123', name: String(sfx) } })).json();
  const h = { authorization: `Bearer ${a.token}` };
  const p = (await app.inject({ method: 'POST', url: `/workspaces/${a.workspaceId}/projects`, headers: h, payload: { name: 'w' } })).json();
  await app.inject({ method: 'PUT', url: `/workspaces/${a.workspaceId}/provider-keys/${provider}`, headers: h, payload: { apiKey: 'sk-workspace-123456' } });
  return { a, h, p };
}
async function run(base: string, h: any, projectId: string, prompt: string) {
  const r = await fetch(`${base}/projects/${projectId}/runs`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: JSON.stringify({ prompt, provider: 'openai', model: 'm' }) });
  const { runId } = await r.json() as any; return (await fetch(`${base}/runs/${runId}/events`, { headers: h })).text();
}
const scripted = (steps: ((n: number) => any)[]): Provider => { let n = 0; return { id: 'openai', async chat() { const f = steps[Math.min(n, steps.length - 1)]; const r = f(n++); return { text: r.text ?? '', toolCalls: r.toolCalls ?? [], stopReason: r.toolCalls?.length ? 'tool_use' : 'stop', usage: { inputTokens: 5, outputTokens: 5 } }; } }; };
const tcall = (name: string, args: any) => ({ toolCalls: [{ id: `${name}${Math.random()}`, name, args }] });

describe('persistent workspace sync (process driver)', () => {
  it('keeps files across runs, syncs back to DB, and syncOut refuses without marker', async () => {
    const app = await buildApp({ prisma, masterKey: MASTER, queueName: `q-${Math.random()}`, providerFor: () => scripted([() => tcall('write_file', { path: 'a.txt', content: 'one' }), () => ({ text: 'done' })]) });
    const { h, p } = await setup(app); const base = await app.listen({ port: 0, host: '127.0.0.1' });
    expect(await run(base, h, p.id, 'x')).toContain('"status":"COMPLETED"');
    expect((await app.inject({ method: 'GET', url: `/projects/${p.id}/file?path=a.txt`, headers: h })).json().content).toBe('one');
    // user edit through API while the workspace is live is written through
    await app.inject({ method: 'PUT', url: `/projects/${p.id}/file`, headers: h, payload: { path: 'a.txt', content: 'two' } });
    await app.inject({ method: 'PUT', url: `/projects/${p.id}/file`, headers: h, payload: { path: 'b.txt', content: 'bee' } });
    await app.inject({ method: 'DELETE', url: `/projects/${p.id}/file?path=b.txt`, headers: h });
    expect((await app.inject({ method: 'GET', url: `/projects/${p.id}/files`, headers: h })).json().map((f: any) => f.path)).toEqual(['a.txt']);
    expect((await app.inject({ method: 'GET', url: `/projects/${p.id}/file?path=a.txt`, headers: h })).json().content).toBe('two');
    // safety: a workspace dir without the marker must never wipe DB files
    const fakeSb: any = { readFile: async () => { throw new Error('ENOENT'); }, listFiles: async () => [] };
    expect(await syncOut(prisma, p.id, fakeSb)).toEqual({ changed: [], deleted: [] });
    expect(await prisma.projectFile.count({ where: { projectId: p.id } })).toBe(1);
    await app.close();
  });
});

(dockerUp ? describe : describe.skip)('docker workspace: agent server + live preview + terminal', () => {
  const prev = process.env.SANDBOX_DRIVER;
  beforeAll(() => { process.env.SANDBOX_DRIVER = 'docker'; }); afterAll(() => { process.env.SANDBOX_DRIVER = prev; });
  it('agent starts a server; preview proxies it; terminal shares the same container; reaper removes idle', async () => {
    const server = 'require("http").createServer((q,s)=>s.end("hello-preview "+q.url)).listen(3000,"0.0.0.0")';
    const app = await buildApp({ prisma, masterKey: MASTER, queueName: `q-${Math.random()}`, previewDomain: 'preview.test', reapIntervalMs: 0,
      providerFor: () => scripted([() => tcall('write_file', { path: 'server.js', content: server }), () => tcall('start_server', { command: 'node server.js', port: 3000 }), () => ({ text: 'running' })]) });
    const { h, p } = await setup(app); const base = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const ev = await run(base, h, p.id, 'start a server');
      expect(ev).toContain('listening on 3000'); expect(ev).toContain('"status":"COMPLETED"');
      // live preview through the capability host
      const pv = (await app.inject({ method: 'POST', url: `/projects/${p.id}/preview`, headers: h, payload: { port: 3000 } })).json();
      expect(pv.url).toMatch(/^http:\/\/[a-f0-9]{30}\.preview\.test\/$/);
      const hostHdr = new URL(pv.url).host; const port = Number(new URL(base).port);
      const body = await new Promise<string>((res, rej) => http.get({ host: '127.0.0.1', port, path: '/x?y=1', headers: { host: hostHdr } }, r => { let d = ''; r.on('data', c => d += c); r.on('end', () => res(d)); }).on('error', rej));
      expect(body).toBe('hello-preview /x?y=1');
      const expired = await new Promise<number>(res => http.get({ host: '127.0.0.1', port, path: '/', headers: { host: `${'0'.repeat(30)}.preview.test` } }, r => res(r.statusCode!)));
      expect(expired).toBe(404);
      // terminal: same container, sees the agent's files; edits sync back to the DB
      const { ticket } = (await app.inject({ method: 'POST', url: `/projects/${p.id}/terminal-ticket`, headers: h })).json();
      const ws = new WebSocket(`ws://127.0.0.1:${port}/terminal?ticket=${ticket}`); let out = '';
      ws.on('message', d => { const t = d.toString(); out += t; if (t.includes('\x1b[6n')) ws.send(JSON.stringify({ t: 'i', d: '\x1b[1;1R' })); }); // answer cursor-position queries like a real terminal emulator would
      await new Promise(r => ws.on('open', r));
      for (let i = 0; i < 40 && !out.includes('$ '); i++) await new Promise(r => setTimeout(r, 250)); // wait for the prompt before typing
      ws.send(JSON.stringify({ t: 'i', d: 'ls; echo from-term > made.txt; echo DONE-$((6*7))\r' }));
      for (let i = 0; i < 60 && !out.includes('DONE-42'); i++) await new Promise(r => setTimeout(r, 250));
      expect(out).toContain('server.js'); expect(out).toContain('DONE-42');
      ws.close(); await new Promise(r => setTimeout(r, 1500));
      expect((await app.inject({ method: 'GET', url: `/projects/${p.id}/file?path=made.txt`, headers: h })).json().content.trim()).toBe('from-term');
      // ticket is one-time
      const ws2 = new WebSocket(`ws://127.0.0.1:${port}/terminal?ticket=${ticket}`); const code = await new Promise<number>(r => ws2.on('close', c => r(c))); expect(code).toBe(4401);
      // reaper: idle workspaces are removed, files survive in the DB
      const redis = (await import('ioredis')).default; const rc = new redis(); await rc.del(usedKey(p.id));
      const reaped = await reapIdleWorkspaces(rc as any, async args => { try { return execFileSync('docker', args).toString(); } catch { return ''; } }); rc.disconnect();
      expect(reaped).toContain(`bloom-p-${p.id}`);
      expect((await app.inject({ method: 'GET', url: `/projects/${p.id}/file?path=server.js`, headers: h })).json().content).toContain('hello-preview');
    } finally { try { execFileSync('docker', ['rm', '-f', `bloom-p-${p.id}`]); } catch { /* gone */ } await app.close(); }
  }, 120000);
});
