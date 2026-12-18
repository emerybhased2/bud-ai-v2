import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml' };

/** dbFile: JSON file used for persistence (null = in memory). */
export function createApp({ dbFile = null } = {}) {
  let todos = [];
  const ready = (async () => { if (dbFile) { try { todos = JSON.parse(await fs.readFile(dbFile, 'utf8')); } catch { todos = []; } } })();
  const save = async () => { if (dbFile) await fs.writeFile(dbFile, JSON.stringify(todos)); };
  const send = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(body === undefined ? '' : JSON.stringify(body)); };
  const body = async req => { const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > 100_000) throw Object.assign(new Error('too large'), { status: 413 }); c.push(x); } try { return JSON.parse(Buffer.concat(c).toString() || '{}'); } catch { throw Object.assign(new Error('invalid JSON'), { status: 400 }); } };
  return http.createServer(async (req, res) => {
    await ready;
    try {
      const url = new URL(req.url, 'http://x'); const m = /^\/api\/todos(?:\/([\w-]+))?$/.exec(url.pathname);
      if (m) {
        const id = m[1];
        if (!id && req.method === 'GET') return send(res, 200, todos);
        if (!id && req.method === 'POST') { const b = await body(req); if (typeof b.title !== 'string' || !b.title.trim()) return send(res, 400, { error: 'title is required' }); const t = { id: randomUUID(), title: b.title.trim().slice(0, 200), done: false }; todos.push(t); await save(); return send(res, 201, t); }
        const t = todos.find(x => x.id === id); if (!t) return send(res, 404, { error: 'not found' });
        if (req.method === 'PATCH') { const b = await body(req); if (typeof b.done === 'boolean') t.done = b.done; if (typeof b.title === 'string' && b.title.trim()) t.title = b.title.trim().slice(0, 200); await save(); return send(res, 200, t); }
        if (req.method === 'DELETE') { todos = todos.filter(x => x !== t); await save(); return send(res, 204); }
        return send(res, 405, { error: 'method not allowed' });
      }
      if (req.method !== 'GET') return send(res, 405, { error: 'method not allowed' });
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const file = path.resolve(PUBLIC, rel); if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, { error: 'forbidden' });
      try { const data = await fs.readFile(file); res.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }); res.end(data); } catch { send(res, 404, { error: 'not found' }); }
    } catch (e) { send(res, e.status ?? 500, { error: e.status ? e.message : 'internal error' }); }
  });
}
