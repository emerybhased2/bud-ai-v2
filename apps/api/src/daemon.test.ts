import { describe, it, expect, beforeAll, afterAll } from 'vitest'; import { mkdtempSync, readFileSync } from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { AddressInfo } from 'node:net';
import { PrismaClient } from '@bloom/db'; import { pair, connect } from '@bloom/daemon'; import { buildApp } from './app.js';
/** Task 52 end-to-end: the REAL daemon client pairs with and connects to the REAL API over HTTP/WebSocket. */
const prisma = new PrismaClient(); const sfx = Date.now(); let app: Awaited<ReturnType<typeof buildApp>>; let base = ''; let stop: { stop(): void } | undefined;
beforeAll(async () => { app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', queueName: `q-${Math.random()}`, inlineWorker: false } as any); await app.listen({ port: 0, host: '127.0.0.1' }); base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`; }, 30000);
afterAll(async () => { stop?.stop(); await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@d.dev` } } }); await app.close(); await prisma.$disconnect(); });
describe('daemon ⇄ API', () => {
  it('pairs with a one-time code, connects outbound, serves confined ops, and stops when revoked', async () => {
    const a = (await app.inject({ method: 'POST', url: '/auth/register', payload: { email: `a${sfx}@d.dev`, password: 'password123', name: String(sfx) } })).json();
    const code = (await app.inject({ method: 'POST', url: `/workspaces/${a.workspaceId}/machines/pair-code`, headers: { authorization: `Bearer ${a.token}` } })).json().code;
    const root = mkdtempSync(path.join(os.tmpdir(), 'dmroot-')); const p = await pair(base, code, 'test-box', root, 'linux'); expect(p.token).toMatch(/^bm_/);
    await expect(pair(base, code, 'again', root)).rejects.toThrow(/invalid or expired/); // single use
    const logs: string[] = []; stop = connect(base, p.token, { root }, m => logs.push(m)); const hub = (app as any).machineHub;
    for (let i = 0; i < 60 && !hub.isOnline(p.machineId); i++) await new Promise(r => setTimeout(r, 100)); expect(hub.isOnline(p.machineId)).toBe(true);
    expect((await hub.call(p.machineId, { op: 'info' })).root).toBe(root);
    await hub.call(p.machineId, { op: 'write', path: 'notes/a.txt', content: 'from the cloud' }); expect(readFileSync(path.join(root, 'notes/a.txt'), 'utf8')).toBe('from the cloud');
    expect((await hub.call(p.machineId, { op: 'exec', command: 'cat notes/a.txt' })).output).toBe('from the cloud');
    await expect(hub.call(p.machineId, { op: 'read', path: '../../etc/passwd' })).rejects.toThrow(/escapes/);
    await app.inject({ method: 'DELETE', url: `/workspaces/${a.workspaceId}/machines/${p.machineId}`, headers: { authorization: `Bearer ${a.token}` } });
    for (let i = 0; i < 60 && hub.isOnline(p.machineId); i++) await new Promise(r => setTimeout(r, 100)); expect(hub.isOnline(p.machineId)).toBe(false);
  }, 30000);
});
