import { describe, it, expect, beforeAll, afterAll } from 'vitest'; import { AddressInfo } from 'node:net'; import WebSocket from 'ws'; import * as pty from 'node-pty';
import { PrismaClient } from '@bloom/db'; import { buildApp } from './app.js';
/** Terminal reattach: a dropped WebSocket must not kill the shell; the next connection gets the scrollback and the same process. */
const prisma = new PrismaClient(); const sfx = Date.now(); let app: Awaited<ReturnType<typeof buildApp>>; let port = 0; let spawned = 0;
beforeAll(async () => { app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', queueName: `q-${Math.random()}`, inlineWorker: false, reattachMs: 800,
  spawnTerm: () => { spawned++; return pty.spawn('/bin/sh', ['-i'], { name: 'xterm', cols: 80, rows: 24, env: { PATH: process.env.PATH ?? '', PS1: '$ ' } as any }) as any; } } as any);
  await app.listen({ port: 0, host: '127.0.0.1' }); port = (app.server.address() as AddressInfo).port; }, 30000);
afterAll(async () => { await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@t.dev` } } }); await app.close(); await prisma.$disconnect(); });
const open = async (token: string, pid: string) => { const t = (await app.inject({ method: 'POST', url: `/projects/${pid}/terminal-ticket`, headers: { authorization: `Bearer ${token}` } })).json().ticket; const ws = new WebSocket(`ws://127.0.0.1:${port}/terminal?ticket=${t}`); let out = ''; ws.on('message', d => out += String(d)); await new Promise<void>((r, j) => { ws.on('open', () => r()); ws.on('error', j); }); return { ws, get out() { return out; } }; };
const until = async (f: () => boolean, ms = 8000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise(r => setTimeout(r, 50)); } };
describe('terminal reattach', () => {
  it('keeps the shell across a reconnect (state + scrollback), replaces older connections, and reaps after the grace period', async () => {
    const a = (await app.inject({ method: 'POST', url: '/auth/register', payload: { email: `a${sfx}@t.dev`, password: 'password123', name: String(sfx) } })).json();
    const pid = (await app.inject({ method: 'POST', url: `/workspaces/${a.workspaceId}/projects`, headers: { authorization: `Bearer ${a.token}` }, payload: { name: 'p' } })).json().id;
    const c1 = await open(a.token, pid); await new Promise(r => setTimeout(r, 500)); c1.ws.send(JSON.stringify({ t: 'i', d: 'X=hello42; echo marker-$X\n' })); await until(() => c1.out.includes('marker-hello42')); c1.ws.close(); await new Promise(r => setTimeout(r, 150));
    const c2 = await open(a.token, pid); await until(() => c2.out.includes('marker-hello42')); await new Promise(r => setTimeout(r, 300)); // scrollback replayed
    c2.ws.send(JSON.stringify({ t: 'i', d: 'echo again-$X\n' })); await until(() => c2.out.includes('again-hello42')); expect(spawned).toBe(1); // same shell: variable survived
    const c3 = await open(a.token, pid); const closed = await new Promise<number>(res => c2.ws.on('close', code => res(code))); expect(closed).toBe(4000); expect(spawned).toBe(1);
    c3.ws.close(); await new Promise(r => setTimeout(r, 1300)); const c4 = await open(a.token, pid); await new Promise(r => setTimeout(r, 500)); expect(spawned).toBe(2); c4.ws.close(); await new Promise(r => setTimeout(r, 1200));
  }, 40000);
});
