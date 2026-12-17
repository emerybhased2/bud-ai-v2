import { randomBytes, scrypt as _scrypt, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from 'node:crypto';
import { promisify } from 'node:util';
const scrypt = promisify(_scrypt) as (p: string, s: Buffer, n: number) => Promise<Buffer>;
export async function hashPassword(pw: string) { const salt = randomBytes(16); const h = await scrypt(pw, salt, 64); return `scrypt$${salt.toString('hex')}$${h.toString('hex')}`; }
export async function verifyPassword(pw: string, stored: string) {
  const [alg, s, h] = stored.split('$'); if (alg !== 'scrypt' || !s || !h) return false;
  const got = await scrypt(pw, Buffer.from(s, 'hex'), 64); const want = Buffer.from(h, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}
export const newToken = () => randomBytes(32).toString('base64url');
export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
function key(master: string) { return createHash('sha256').update(master).digest(); }
export function encryptSecret(plain: string, master: string) {
  const iv = randomBytes(12); const c = createCipheriv('aes-256-gcm', key(master), iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64');
}
export function decryptSecret(blob: string, master: string) {
  const b = Buffer.from(blob, 'base64'); const d = createDecipheriv('aes-256-gcm', key(master), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}
