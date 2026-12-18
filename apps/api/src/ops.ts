import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@bloom/db';
import type { Redis } from 'ioredis';
import { timingSafeEqual } from 'node:crypto';

/** Task 57/63: security headers, readiness probe, and a Prometheus-format /metrics endpoint (protected by METRICS_TOKEN when set; hidden otherwise in production). */
export function registerOps(app: FastifyInstance, d: { prisma: PrismaClient; redis: () => Redis; queues?: () => { name: string; count: () => Promise<Record<string, number>> }[] }) {
  const started = Date.now(); const counts = new Map<string, number>(); const lat = new Map<string, { n: number; sum: number }>();
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff'); reply.header('referrer-policy', 'no-referrer'); reply.header('x-frame-options', 'DENY'); reply.header('cross-origin-resource-policy', 'same-site');
    if (!reply.hasHeader('content-security-policy')) reply.header('content-security-policy', "default-src 'none'; frame-ancestors 'none'"); // the API serves JSON, never documents
    if (process.env.NODE_ENV === 'production') reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    return payload;
  });
  app.addHook('onResponse', async (req, reply) => {
    const route = req.routeOptions?.url ?? 'unmatched'; const k = `${req.method} ${route} ${reply.statusCode}`; counts.set(k, (counts.get(k) ?? 0) + 1);
    const l = lat.get(route) ?? { n: 0, sum: 0 }; l.n++; l.sum += reply.elapsedTime / 1000; lat.set(route, l);
  });
  app.get('/ready', async (_req, reply) => {
    const checks: Record<string, boolean> = {};
    try { await d.prisma.$queryRaw`SELECT 1`; checks.postgres = true; } catch { checks.postgres = false; }
    try { checks.redis = (await d.redis().ping()) === 'PONG'; } catch { checks.redis = false; }
    const ok = Object.values(checks).every(Boolean); return reply.code(ok ? 200 : 503).send({ ok, checks });
  });
  app.get('/metrics', async (req, reply) => {
    const tok = process.env.METRICS_TOKEN; if (!tok && process.env.NODE_ENV === 'production') return reply.code(404).send({ error: 'not found' });
    if (tok) { const got = String(req.headers.authorization ?? '').replace(/^Bearer /, ''); const a = Buffer.from(got), b = Buffer.from(tok); if (a.length !== b.length || !timingSafeEqual(a, b)) return reply.code(401).send({ error: 'unauthorized' }); }
    const lines = ['# TYPE bloom_uptime_seconds gauge', `bloom_uptime_seconds ${Math.round((Date.now() - started) / 1000)}`, '# TYPE bloom_http_requests_total counter'];
    for (const [k, v] of counts) { const [m, r, s] = [k.split(' ')[0], k.split(' ').slice(1, -1).join(' '), k.split(' ').at(-1)]; lines.push(`bloom_http_requests_total{method="${m}",route="${r}",status="${s}"} ${v}`); }
    lines.push('# TYPE bloom_http_request_seconds summary'); for (const [r, l] of lat) lines.push(`bloom_http_request_seconds_sum{route="${r}"} ${l.sum.toFixed(4)}`, `bloom_http_request_seconds_count{route="${r}"} ${l.n}`);
    for (const q of d.queues?.() ?? []) { const c = await q.count().catch(() => ({})); for (const [s, n] of Object.entries(c)) lines.push(`bloom_queue_jobs{queue="${q.name}",state="${s}"} ${n}`); }
    return reply.header('content-type', 'text/plain; version=0.0.4').send(lines.join('\n') + '\n');
  });
}
