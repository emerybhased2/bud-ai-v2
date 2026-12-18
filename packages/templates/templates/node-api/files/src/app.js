import http from 'node:http';
import { randomUUID } from 'node:crypto';

const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
async function readBody(req, limit = 1_000_000) {
  let size = 0; const chunks = [];
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('payload too large'), { status: 413 }); chunks.push(c); }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }); }
}

/** Creates the HTTP server. `routes` can be extended by add-ons: routes.push({ method, path, handler }). */
export function createApp({ store = new Map(), routes = [] } = {}) {
  const all = [
    { method: 'GET', path: '/health', handler: () => ({ status: 200, body: { ok: true } }) },
    { method: 'GET', path: '/items', handler: () => ({ status: 200, body: [...store.values()] }) },
    { method: 'POST', path: '/items', handler: ({ body }) => {
      if (typeof body.name !== 'string' || !body.name.trim()) return { status: 400, body: { error: 'name is required' } };
      const item = { id: randomUUID(), name: body.name.trim(), createdAt: new Date().toISOString() }; store.set(item.id, item); return { status: 201, body: item };
    } },
    { method: 'GET', path: '/items/:id', handler: ({ params }) => store.has(params.id) ? { status: 200, body: store.get(params.id) } : { status: 404, body: { error: 'not found' } } },
    { method: 'DELETE', path: '/items/:id', handler: ({ params }) => store.delete(params.id) ? { status: 204 } : { status: 404, body: { error: 'not found' } } },
    ...routes,
  ];
  const match = (pattern, pathname) => {
    const a = pattern.split('/'), b = pathname.split('/'); if (a.length !== b.length) return null; const params = {};
    for (let i = 0; i < a.length; i++) { if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]); else if (a[i] !== b[i]) return null; }
    return params;
  };
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      for (const r of all) {
        if (r.method !== req.method) continue; const params = match(r.path, url.pathname); if (!params) continue;
        const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readBody(req) : {};
        const out = await r.handler({ req, params, body, query: Object.fromEntries(url.searchParams) });
        if (out.status === 204) { res.writeHead(204); return res.end(); } return json(res, out.status, out.body);
      }
      json(res, 404, { error: 'not found' });
    } catch (e) { json(res, e.status ?? 500, { error: e.status ? e.message : 'internal error' }); }
  });
}
