import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

async function withServer(fn) { const s = createApp(); await new Promise(r => s.listen(0, '127.0.0.1', r)); try { await fn(`http://127.0.0.1:${s.address().port}`); } finally { await new Promise(r => s.close(r)); } }
const post = (base, p, b, method = 'POST') => fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });

test('serves the frontend', () => withServer(async base => { const r = await fetch(base); assert.equal(r.status, 200); assert.match(await r.text(), /<title>Todos<\/title>/); }));
test('todo lifecycle', () => withServer(async base => {
  assert.equal((await post(base, '/api/todos', {})).status, 400);
  const t = await (await post(base, '/api/todos', { title: 'write tests' })).json(); assert.equal(t.done, false);
  const u = await (await post(base, `/api/todos/${t.id}`, { done: true }, 'PATCH')).json(); assert.equal(u.done, true);
  assert.equal((await fetch(`${base}/api/todos/${t.id}`, { method: 'DELETE' })).status, 204);
  assert.deepEqual(await (await fetch(`${base}/api/todos`)).json(), []);
}));
test('path traversal is blocked', () => withServer(async base => { const r = await fetch(`${base}/..%2f..%2fpackage.json`); assert.ok([403, 404].includes(r.status)); }));
