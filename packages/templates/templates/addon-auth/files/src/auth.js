import { scrypt, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import { promisify } from 'node:util';
const scryptAsync = promisify(scrypt);

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 8) throw new Error('password must be at least 8 characters');
  const salt = randomBytes(16); const key = await scryptAsync(password, salt, 64);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}
export async function verifyPassword(password, stored) {
  const [alg, s, k] = String(stored).split('$'); if (alg !== 'scrypt' || !s || !k) return false;
  const expected = Buffer.from(k, 'base64'); const key = await scryptAsync(String(password), Buffer.from(s, 'base64'), expected.length);
  return timingSafeEqual(key, expected);
}

const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
/** Signed token: base64url(payload).signature. Expires after ttlSeconds. */
export function signToken(payload, secret, ttlSeconds = 3600) {
  if (!secret || secret.length < 16) throw new Error('AUTH_SECRET must be at least 16 characters');
  const body = b64({ ...payload, exp: Math.floor(Date.now() / 1000) + ttlSeconds });
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
export function verifyToken(token, secret) {
  const [body, sig] = String(token ?? '').split('.'); if (!body || !sig) return null;
  const good = createHmac('sha256', secret).update(body).digest(); const given = Buffer.from(sig, 'base64url');
  if (given.length !== good.length || !timingSafeEqual(given, good)) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString()); return p.exp > Date.now() / 1000 ? p : null;
}

/** store: { findByEmail(email), create({ email, passwordHash }) } — an in-memory store is provided for tests/dev. */
export function memoryStore() { const users = new Map(); return { async findByEmail(e) { return users.get(e) ?? null; }, async create(u) { const user = { id: String(users.size + 1), ...u }; users.set(u.email, user); return user; } }; }
export function createAuth({ store, secret, ttlSeconds = 3600 }) {
  const normalize = e => String(e ?? '').trim().toLowerCase();
  const validEmail = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
  return {
    async register(email, password) {
      email = normalize(email); if (!validEmail(email)) throw Object.assign(new Error('invalid email'), { status: 400 });
      if (await store.findByEmail(email)) throw Object.assign(new Error('email already registered'), { status: 409 });
      const user = await store.create({ email, passwordHash: await hashPassword(password) }); return { id: user.id, email, token: signToken({ sub: user.id, email }, secret, ttlSeconds) };
    },
    async login(email, password) {
      const user = await store.findByEmail(normalize(email)); const ok = user ? await verifyPassword(password, user.passwordHash) : (await hashPassword('dummy-password'), false); // equalize timing
      if (!ok) throw Object.assign(new Error('invalid credentials'), { status: 401 }); return { id: user.id, email: user.email, token: signToken({ sub: user.id, email: user.email }, secret, ttlSeconds) };
    },
    /** For an http request: returns the token payload or null. */
    authenticate(req) { const h = req.headers.authorization ?? ''; return h.startsWith('Bearer ') ? verifyToken(h.slice(7), secret) : null; },
  };
}
