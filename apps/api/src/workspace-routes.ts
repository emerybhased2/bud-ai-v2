import type { FastifyInstance, FastifyRequest } from 'fastify';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import * as pty from 'node-pty';
import type { Redis } from 'ioredis';
import type { PrismaClient } from '@bloom/db';
import { DockerSandbox } from '@bloom/sandbox';
import { inspectPage, renderReport } from './inspect.js';
import { openWorkspace, syncOut, usedKey, workspacesDir, IDLE_SECONDS, type WorkspaceFactory } from './workspace.js';

interface Ctx {
  prisma: PrismaClient; redis: Redis; factory: WorkspaceFactory; previewDomain: string; previewResolve?: (projectId: string) => Promise<string | null>; spawnTerm?: (projectId: string) => TermSession['term']; reattachMs?: number;
  auth: (req: FastifyRequest) => Promise<void>; projectFor: (req: FastifyRequest, id: string, min: any) => Promise<{ id: string; workspaceId: string }>; fail: (code: number, msg: string) => never;
}
interface TermSession { term: { onData(cb: (d: string) => void): unknown; onExit(cb: () => void): unknown; write(d: string): void; resize(c: number, r: number): void; kill(): void }; scroll: string[]; size: number; socket?: { send(d: string): void; close(c?: number, r?: string): void; readyState: number }; killTimer?: NodeJS.Timeout; tick?: NodeJS.Timeout }
const REATTACH_MS = 120_000; const termSessions = new Map<string, TermSession>();
const tok = () => randomBytes(15).toString('hex'); // 30 hex chars: capability in URL / host label

export async function registerWorkspaceRoutes(app: FastifyInstance, c: Ctx) {
  const { prisma, redis, factory } = c;
  const dockerOnly = async (projectId: string) => { const sb = await openWorkspace({ prisma, redis, factory }, projectId); if (!(sb instanceof DockerSandbox)) return c.fail(501, 'terminal and live preview require SANDBOX_DRIVER=docker'); return sb; };

  // ---- terminal (WebSocket + one-time ticket; browsers can't set Authorization on WS)
  if (!app.hasDecorator('websocketServer')) await app.register((await import('@fastify/websocket')).default);
  app.post('/projects/:id/terminal-ticket', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, (req.params as any).id, 'MEMBER'); const t = tok();
    await redis.set(`tt:${t}`, `${p.id}:${req.userId}`, 'EX', 60); return { ticket: t };
  });
  app.get('/terminal', { websocket: true }, async (socket, req) => {
    const ticket = String((req.query as any).ticket ?? '');
    const v = ticket ? await redis.getdel(`tt:${ticket}`) : null;
    if (!v) { socket.close(4401, 'bad ticket'); return; }
    const [projectId, userId] = v.split(':'); const skey = `${projectId}:${userId}`;
    // Reattach: a shell survives a dropped connection for REATTACH_MS (one session per user+project); the new socket gets the scrollback.
    let sess = termSessions.get(skey); let sb: DockerSandbox | undefined;
    if (sess) { clearTimeout(sess.killTimer); sess.socket?.close(4000, 'replaced by a newer connection'); sess.socket = socket as any; socket.send(sess.scroll.join('')); }
    else {
      try { if (!c.spawnTerm) sb = await dockerOnly(projectId) as DockerSandbox; } catch (e: any) { socket.send(`\r\n[bloom] ${e.message}\r\n`); socket.close(); return; }
      const term = c.spawnTerm ? c.spawnTerm(projectId) : pty.spawn('docker', sb!.shellArgs(), { name: 'xterm-256color', cols: 100, rows: 28, env: { PATH: process.env.PATH ?? '', DOCKER_HOST: process.env.DOCKER_HOST ?? '' } as any });
      const ws = await prisma.project.findUnique({ where: { id: projectId } });
      if (ws) await prisma.auditLog.create({ data: { workspaceId: ws.workspaceId, userId, action: 'terminal.open', detail: { projectId } } }).catch(() => {});
      const me: TermSession = { term, scroll: [], size: 0, socket: socket as any, killTimer: undefined, tick: undefined }; sess = me; termSessions.set(skey, me);
      term.onData(d => { me.scroll.push(d); me.size += d.length; while (me.size > 64_000 && me.scroll.length > 1) me.size -= me.scroll.shift()!.length; if (me.socket?.readyState === 1) me.socket.send(d); });
      const end = async () => { clearInterval(me.tick); clearTimeout(me.killTimer); termSessions.delete(skey); if (sb) await syncOut(prisma, projectId, sb).catch(() => {}); };
      (me as any).end = end; term.onExit(() => { me.socket?.close(); void end(); });
      me.tick = setInterval(async () => { await redis.set(usedKey(projectId), '1', 'EX', IDLE_SECONDS); if (sb) await syncOut(prisma, projectId, sb).catch(() => {}); }, 3000);
    }
    const me = sess; const mine = socket as any;
    socket.on('message', (raw: Buffer) => {
      try { const m = JSON.parse(raw.toString()); if (m.t === 'i' && typeof m.d === 'string') me.term.write(m.d); else if (m.t === 'r') me.term.resize(Math.min(500, Math.max(10, m.c | 0)), Math.min(200, Math.max(3, m.r | 0))); } catch { /* ignore malformed */ }
    });
    socket.on('close', () => { if (me.socket !== mine) return; me.socket = undefined; me.killTimer = setTimeout(() => { try { me.term.kill(); } catch { /* gone */ } void (me as any).end?.(); }, c.reattachMs ?? REATTACH_MS); });
  });

  // ---- explicit workspace sync (also useful after the agent/terminal changed files)
  app.post('/projects/:id/sync', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, (req.params as any).id, 'MEMBER');
    const sb = await openWorkspace({ prisma, redis, factory }, p.id); return syncOut(prisma, p.id, sb);
  });

  // ---- live preview: capability URL on its own origin (<token>.<previewDomain>), proxied to the container
  app.post('/projects/:id/preview', { preHandler: c.auth }, async (req) => {
    const p = await c.projectFor(req, (req.params as any).id, 'VIEWER');
    const { port } = z.object({ port: z.number().int().min(1024).max(65535).default(3000) }).parse(req.body ?? {});
    await dockerOnly(p.id); const t = tok();
    await redis.set(`pv:${t}`, JSON.stringify({ projectId: p.id, port }), 'EX', 3600);
    return { url: `http://${t}.${c.previewDomain}/`, expiresIn: 3600 };
  });
  // ---- visual inspection (Task 45): real headless Chromium, network closed (see inspect.ts)
  const inspectBody = z.object({ mode: z.enum(['static', 'live']).default('static'), port: z.number().int().min(1024).max(65535).default(3000), path: z.string().max(300).optional(), urlPath: z.string().max(300).optional(),
    width: z.number().int().min(240).max(2560).default(1280), height: z.number().int().min(240).max(2000).default(800), fullPage: z.boolean().default(false) });
  async function doInspect(req: FastifyRequest, screenshot: boolean) {
    const p = await c.projectFor(req, (req.params as any).id, 'MEMBER'); const b = inspectBody.parse(req.body ?? {});
    let o: Parameters<typeof inspectPage>[0];
    if (b.mode === 'live') { const sb = await openWorkspace({ prisma, redis, factory }, p.id); if (!(sb instanceof DockerSandbox)) return c.fail(400, 'live inspection requires SANDBOX_DRIVER=docker'); const ip = await sb.ip().catch(() => null); if (!ip) return c.fail(409, 'workspace is not running; start the dev server first'); o = { mode: 'live', ip, port: b.port, urlPath: b.urlPath }; }
    else { const live = await openLive(p.id); if (live) await syncOut(prisma, p.id, live); const rows = new Map((await prisma.projectFile.findMany({ where: { projectId: p.id } })).map(f => [f.path, f.content])); o = { mode: 'static', entry: b.path, readFile: async f => rows.get(f) ?? null }; }
    let rep; try { rep = await inspectPage({ ...o, viewport: { width: b.width, height: b.height }, screenshot, fullPage: b.fullPage }); } catch (e: any) { return c.fail(503, `inspection unavailable: ${String(e.message).split('\n')[0]}`); }
    await prisma.auditLog.create({ data: { workspaceId: p.workspaceId, userId: req.userId, action: screenshot ? 'preview.screenshot' : 'preview.inspect', detail: { mode: b.mode } } }).catch(() => {});
    return rep;
  }
  const openLive = async (projectId: string) => (await redis.exists(usedKey(projectId))) ? factory(`${workspacesDir()}/${projectId}`, projectId).catch(() => null) : null;
  app.post('/projects/:id/inspect', { preHandler: c.auth }, async req => { const { screenshot, ...r } = await doInspect(req, false) as any; return { ...r, report: renderReport({ screenshot, ...r }) }; });
  app.post('/projects/:id/screenshot', { preHandler: c.auth }, async (req, reply) => {
    const r = await doInspect(req, true) as any; if (!r.screenshot) return c.fail(502, 'could not capture a screenshot');
    return reply.header('content-type', 'image/png').header('cache-control', 'no-store').send(r.screenshot);
  });

  const hostRe = new RegExp(`^([a-f0-9]{30})\\.${c.previewDomain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  const ipCache = new Map<string, { ip: string; at: number }>();
  const resolveIp = (projectId: string): Promise<string | null> => c.previewResolve ? c.previewResolve(projectId) : (new DockerSandbox('/nonexistent', { name: `bloom-p-${projectId}`, network: 'internal' }).ip().catch(() => null) as Promise<string | null>);
  // WebSocket upgrades on preview hosts (HMR/live-reload): tunnel the raw socket to the container. Same capability token, same cookie/authorization stripping.
  app.addHook('onReady', async () => {
    const server = app.server; const others = server.listeners('upgrade') as ((...a: any[]) => void)[]; server.removeAllListeners('upgrade');
    server.on('upgrade', async (req: http.IncomingMessage, socket: import('node:net').Socket, head: Buffer) => {
      const m = hostRe.exec(String(req.headers.host ?? '')); if (!m) { for (const l of others) l.call(server, req, socket, head); return; }
      const deny = (code: number, msg: string) => { socket.end(`HTTP/1.1 ${code} ${msg}\r\nconnection: close\r\ncontent-length: 0\r\n\r\n`); };
      try {
        const spec = await redis.get(`pv:${m[1]}`); if (!spec) return deny(404, 'Not Found'); const { projectId, port } = JSON.parse(spec) as { projectId: string; port: number };
        const ip = await resolveIp(projectId); if (!ip) return deny(502, 'Bad Gateway'); await redis.expire(usedKey(projectId), IDLE_SECONDS);
        const up = (await import('node:net')).connect(port, ip); up.setTimeout(0);
        up.on('connect', () => {
          const h = { ...req.headers, host: `127.0.0.1:${port}` } as Record<string, any>; delete h.cookie; delete h.authorization;
          up.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(h).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`).join('\r\n')}\r\n\r\n`); if (head.length) up.write(head); socket.pipe(up); up.pipe(socket);
        });
        up.on('error', () => socket.destroy()); socket.on('error', () => up.destroy()); socket.on('close', () => up.destroy()); up.on('close', () => socket.destroy());
      } catch { socket.destroy(); }
    });
  });
  app.addHook('onRequest', async (req, reply) => {
    const m = hostRe.exec(String(req.headers.host ?? '')); if (!m) return;
    reply.hijack();
    const send = (code: number, msg: string) => { reply.raw.writeHead(code, { 'content-type': 'text/plain' }); reply.raw.end(msg); };
    const spec = await redis.get(`pv:${m[1]}`); if (!spec) return send(404, 'Preview link expired');
    const { projectId, port } = JSON.parse(spec) as { projectId: string; port: number };
    let hit = ipCache.get(projectId);
    if (!hit || Date.now() - hit.at > 10_000) {
      const sb = await resolveIp(projectId);
      if (!sb) return send(502, 'Workspace is not running. Start the dev server first.'); hit = { ip: sb, at: Date.now() }; ipCache.set(projectId, hit);
    }
    await redis.expire(usedKey(projectId), IDLE_SECONDS);
    const headers = { ...req.headers, host: `127.0.0.1:${port}` } as http.OutgoingHttpHeaders; delete headers.cookie; delete headers.authorization;
    const up = http.request({ host: hit.ip, port, method: req.method, path: req.url, headers, timeout: 30_000 }, r => { reply.raw.writeHead(r.statusCode ?? 502, r.headers); r.pipe(reply.raw); });
    up.on('error', () => { if (!reply.raw.headersSent) send(502, `Nothing is listening on port ${port} in the workspace yet.`); else reply.raw.end(); });
    up.on('timeout', () => up.destroy());
    req.raw.pipe(up);
  });
}

/** Remove persistent project containers that have been idle (no activity key). Workspace dirs stay; DB already synced. */
export async function reapIdleWorkspaces(redis: Redis, docker: (args: string[]) => Promise<string>) {
  const names = (await docker(['ps', '--filter', 'label=bloom=1', '--filter', 'name=bloom-p-', '--format', '{{.Names}}'])).split('\n').filter(Boolean);
  const reaped: string[] = [];
  for (const n of names) { const id = n.replace('bloom-p-', ''); if (!(await redis.exists(usedKey(id)))) { await docker(['rm', '-f', n]); reaped.push(n); } }
  return reaped;
}
