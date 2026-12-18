import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

async function withServer(fn) {
  const server = createApp(); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { await new Promise(r => server.close(r)); }
}

test('health', () => withServer(async base => { const r = await fetch(`${base}/health`); assert.equal(r.status, 200); assert.deepEqual(await r.json(), { ok: true }); }));

test('items CRUD and validation', () => withServer(async base => {
  const bad = await fetch(`${base}/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); assert.equal(bad.status, 400);
  const created = await fetch(`${base}/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: ' pen ' }) }); assert.equal(created.status, 201);
  const item = await created.json(); assert.equal(item.name, 'pen');
  assert.equal((await fetch(`${base}/items/${item.id}`)).status, 200);
  assert.equal((await (await fetch(`${base}/items`)).json()).length, 1);
  assert.equal((await fetch(`${base}/items/${item.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await fetch(`${base}/items/${item.id}`)).status, 404);
}));

test('malformed JSON is a 400, unknown route a 404', () => withServer(async base => {
  assert.equal((await fetch(`${base}/items`, { method: 'POST', body: '{nope' })).status, 400);
  assert.equal((await fetch(`${base}/nothing`)).status, 404);
}));
