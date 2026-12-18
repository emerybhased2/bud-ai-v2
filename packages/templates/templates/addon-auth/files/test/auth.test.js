import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, signToken, verifyToken, createAuth, memoryStore } from '../src/auth.js';
const SECRET = 'test-secret-0123456789';

test('password hashing', async () => {
  const h = await hashPassword('correct horse'); assert.notEqual(h, 'correct horse');
  assert.equal(await verifyPassword('correct horse', h), true); assert.equal(await verifyPassword('wrong horse', h), false); assert.equal(await verifyPassword('x', 'garbage'), false);
  await assert.rejects(hashPassword('short'));
});
test('tokens: valid, tampered, expired', () => {
  const t = signToken({ sub: '1' }, SECRET); assert.equal(verifyToken(t, SECRET).sub, '1');
  assert.equal(verifyToken(t + 'x', SECRET), null); assert.equal(verifyToken(t, 'another-secret-0123456'), null); assert.equal(verifyToken(signToken({ sub: '1' }, SECRET, -10), SECRET), null);
  assert.throws(() => signToken({}, 'short'));
});
test('register/login/authenticate', async () => {
  const auth = createAuth({ store: memoryStore(), secret: SECRET });
  const u = await auth.register(' A@Example.com ', 'password123'); assert.equal(u.email, 'a@example.com');
  await assert.rejects(auth.register('a@example.com', 'password123'), e => e.status === 409);
  await assert.rejects(auth.register('nope', 'password123'), e => e.status === 400);
  await assert.rejects(auth.login('a@example.com', 'bad-password'), e => e.status === 401); await assert.rejects(auth.login('ghost@example.com', 'password123'), e => e.status === 401);
  const l = await auth.login('A@example.com', 'password123'); assert.equal(auth.authenticate({ headers: { authorization: `Bearer ${l.token}` } }).email, 'a@example.com'); assert.equal(auth.authenticate({ headers: {} }), null);
});
