import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Redis } from 'ioredis';
import type { PrismaClient, Role } from '@bloom/db';
import { newToken, sha256 } from './crypto.js';

/** Server side of the desktop daemon (Tasks 52–53): pairing, authenticated outbound WebSocket, request/response relay. */
export type MachineOp = { op: 'exec'; command: string; cwd?: string; timeoutMs?: number } | { op: 'read'; path: string } | { op: 'write'; path: string; content: string } | { op: 'list'; path?: string } | { op: 'info' };

export class MachineHub {
  private sockets = new Map<string, { send(d: string): void; close(): void }>(); private pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; machineId: string }>();
  isOnline(id: string) { return this.sockets.has(id); }
  attach(id: string, s: { send(d: string): void; close(): void }) { this.sockets.get(id)?.close(); this.sockets.set(id, s); }
  detach(id: string, s?: unknown) { if (!s || this.sockets.get(id) === s) { this.sockets.delete(id); for (const [k, p] of this.pending) if (p.machineId === id) { clearTimeout(p.timer); p.reject(new Error('machine disconnected')); this.pending.delete(k); } } }
  handle(machineId: string, raw: string) { let m: any; try { m = JSON.parse(raw); } catch { return; } const p = m?.id && this.pending.get(m.id); if (!p || p.machineId !== machineId) return; clearTimeout(p.timer); this.pending.delete(m.id); m.ok ? p.resolve(m.result) : p.reject(new Error(String(m.error ?? 'failed'))); }
  call<T = any>(machineId: string, op: MachineOp, timeoutMs = 130_000): Promise<T> {
    const s = this.sockets.get(machineId); if (!s) return Promise.reject(new Error('machine is offline: start `bloom-daemon run` on it'));
    const id = randomUUID(); return new Promise<T>((resolve, reject) => { const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('machine did not answer in time')); }, timeoutMs); this.pending.set(id, { resolve: resolve as any, reject, timer, machineId }); s.send(JSON.stringify({ id, op })); });
  }
  close(id: string) { this.sockets.get(id)?.close(); this.detach(id); }
}

interface Ctx {
  prisma: PrismaClient; redis: Redis; hub: MachineHub; auth: (req: FastifyRequest) => Promise<void>; requireRole: (uid: string, wid: string, min: Role) => Promise<unknown>;
  fail: (c: number, m: string) => never; audit: (wid: string, uid: string | undefined, a: string, d?: object) => Promise<unknown>;
}
const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from(randomBytes(8), b => ALPHA[b % ALPHA.length]).join('').replace(/^(.{4})/, '$1-');

export async function registerMachineRoutes(app: FastifyInstance, c: Ctx) {
  const { prisma, redis, hub } = c;
  app.post('/workspaces/:wid/machines/pair-code', { preHandler: c.auth }, async req => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'ADMIN'); const code = newCode();
    await redis.set(`mpair:${code}`, wid, 'EX', 600); await c.audit(wid, req.userId, 'machine.pair_code', {}); return { code, expiresInSeconds: 600 };
  });
  // Unauthenticated by design (the daemon has no account): gated by a short-lived single-use code + strict rate limit.
  app.post('/machines/pair', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async req => {
    const b = z.object({ code: z.string().min(4).max(20), name: z.string().min(1).max(80), platform: z.string().max(40).default(''), rootDir: z.string().max(300).default('') }).parse(req.body);
    const wid = await redis.getdel(`mpair:${b.code.toUpperCase().trim()}`); if (!wid) return c.fail(400, 'invalid or expired pairing code');
    const token = `bm_${newToken()}`; const m = await prisma.machine.create({ data: { workspaceId: wid, name: b.name, platform: b.platform, rootDir: b.rootDir, tokenHash: sha256(token) } });
    await c.audit(wid, undefined, 'machine.pair', { machineId: m.id, name: b.name }); return { machineId: m.id, token };
  });
  app.get('/workspaces/:wid/machines', { preHandler: c.auth }, async req => {
    const { wid } = req.params as any; await c.requireRole(req.userId!, wid, 'MEMBER');
    return (await prisma.machine.findMany({ where: { workspaceId: wid, revokedAt: null }, orderBy: { createdAt: 'asc' } })).map(m => ({ id: m.id, name: m.name, platform: m.platform, rootDir: m.rootDir, lastSeenAt: m.lastSeenAt, online: hub.isOnline(m.id) }));
  });
  app.delete('/workspaces/:wid/machines/:mid', { preHandler: c.auth }, async req => {
    const { wid, mid } = req.params as any; await c.requireRole(req.userId!, wid, 'ADMIN'); const r = await prisma.machine.updateMany({ where: { id: mid, workspaceId: wid, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) return c.fail(404, 'not found'); hub.close(mid); await c.audit(wid, req.userId, 'machine.revoke', { machineId: mid }); return { ok: true };
  });
  if (!app.hasDecorator('websocketServer')) await app.register((await import('@fastify/websocket')).default);
  app.get('/machines/connect', { websocket: true, preValidation: async (req, reply) => { // authenticate BEFORE the upgrade completes
    const h = String(req.headers.authorization ?? ''); const m = h.startsWith('Bearer ') ? await prisma.machine.findUnique({ where: { tokenHash: sha256(h.slice(7)) } }) : null;
    if (!m || m.revokedAt) return reply.code(401).send({ error: 'unauthorized' }); (req as any).machine = m;
  } }, (socket, req) => {
    const m = (req as any).machine as { id: string; workspaceId: string }; hub.attach(m.id, socket as any); void prisma.machine.update({ where: { id: m.id }, data: { lastSeenAt: new Date() } }).catch(() => {});
    const beat = setInterval(() => { try { (socket as any).ping(); } catch { /* closed */ } void prisma.machine.update({ where: { id: m.id }, data: { lastSeenAt: new Date() } }).catch(() => {}); }, 30_000);
    socket.on('message', (raw: Buffer) => hub.handle(m.id, String(raw))); socket.on('close', () => { clearInterval(beat); hub.detach(m.id, socket); }); socket.on('error', () => { /* close follows */ });
  });
}
