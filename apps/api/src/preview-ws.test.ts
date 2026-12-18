import { describe, it, expect, beforeAll, afterAll } from 'vitest'; import http from 'node:http'; import { AddressInfo } from 'node:net'; import WebSocket, { WebSocketServer } from 'ws';
import { PrismaClient } from '@bloom/db'; import { buildApp } from './app.js';
/** Live-preview WebSocket tunnelling (HMR): upstream "dev server" speaks WS; the capability host must tunnel it, and must not leak cookies/authorization. */
const prisma = new PrismaClient(); const sfx = Date.now(); let app: Awaited<ReturnType<typeof buildApp>>; let port = 0; const seen: http.IncomingHttpHeaders[] = [];
const upstream = http.createServer((_q, s) => s.end('http-ok')); const wss = new WebSocketServer({ server: upstream }); wss.on('connection', (ws, req) => { seen.push(req.headers); ws.on('message', m => ws.send(`echo:${m}`)); });
let uport = 0;
beforeAll(async () => { await new Promise<void>(r => upstream.listen(0, '127.0.0.1', r)); uport = (upstream.address() as AddressInfo).port;
  app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', queueName: `q-${Math.random()}`, inlineWorker: false, previewDomain: 'preview.test', previewResolve: async () => '127.0.0.1' } as any);
  await app.listen({ port: 0, host: '127.0.0.1' }); port = (app.server.address() as AddressInfo).port; }, 30000);
afterAll(async () => { await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@p.dev` } } }); await app.close(); await prisma.$disconnect(); upstream.close(); wss.close(); });
describe('preview websocket proxy', () => {
  it('tunnels WS and HTTP on a valid capability host, strips credentials, refuses unknown/expired tokens, leaves normal WS routes alone', async () => {
    const token = 'a'.repeat(30); const { Redis } = await import('ioredis'); const r = new Redis('redis://localhost:6379'); await r.set(`pv:${token}`, JSON.stringify({ projectId: 'proj-x', port: uport }), 'EX', 60);
    const host = `${token}.preview.test`;
    const echo = await new Promise<string>((res, rej) => { const ws = new WebSocket(`ws://127.0.0.1:${port}/hmr`, { headers: { host, cookie: 'session=SECRET', authorization: 'Bearer SECRET' } }); ws.on('open', () => ws.send('ping')); ws.on('message', m => { res(String(m)); ws.close(); }); ws.on('error', rej); });
    expect(echo).toBe('echo:ping'); expect(seen[0].cookie).toBeUndefined(); expect(seen[0].authorization).toBeUndefined(); expect(seen[0].host).toBe(`127.0.0.1:${uport}`);
    const html = await new Promise<string>((res, rej) => http.get({ host: '127.0.0.1', port, path: '/', headers: { host } }, q => { let b = ''; q.on('data', d => b += d); q.on('end', () => res(b)); }).on('error', rej)); expect(html).toBe('http-ok');
    const bad = await new Promise<number>(res => { const ws = new WebSocket(`ws://127.0.0.1:${port}/hmr`, { headers: { host: `${'b'.repeat(30)}.preview.test` } }); ws.on('unexpected-response', (_q, rs) => res(rs.statusCode!)); ws.on('error', () => {}); }); expect(bad).toBe(404);
    const norm = await new Promise<number>(res => { const ws = new WebSocket(`ws://127.0.0.1:${port}/machines/connect`, { headers: { authorization: 'Bearer nope' } }); ws.on('unexpected-response', (_q, rs) => res(rs.statusCode!)); ws.on('error', () => {}); }); expect(norm).toBe(401);
    r.disconnect();
  }, 30000);
});
