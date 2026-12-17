import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path'; import { symlinkSync } from 'node:fs';
import { ProcessSandbox, classifyCommand, redact } from './index.js';
let sb: ProcessSandbox;
beforeEach(async () => { sb = await new ProcessSandbox(mkdtempSync(path.join(tmpdir(), 'sb-'))).init(); });
describe('sandbox', () => {
  it('writes/reads/lists/deletes', async () => { await sb.writeFile('a/b.txt', 'hi'); expect(await sb.readFile('a/b.txt')).toBe('hi'); expect(await sb.listFiles()).toEqual(['a/b.txt']); await sb.deleteFile('a/b.txt'); expect(await sb.listFiles()).toEqual([]); });
  it('blocks traversal', async () => { await expect(sb.readFile('../../etc/passwd')).rejects.toThrow(/escapes/); await expect(sb.writeFile('/etc/x', 'x')).rejects.toThrow(/escapes/); });
  it('blocks symlink escape', async () => { symlinkSync('/etc', path.join(sb.root, 'link')); await expect(sb.readFile('link/hostname')).rejects.toThrow(/escapes/); });
  it('exec runs in cwd with scrubbed env', async () => { process.env.SECRET_X = 'topsecret'; const r = await sb.exec('pwd; echo "[$SECRET_X]"'); expect(r.stdout).toContain('[]'); expect(r.exitCode).toBe(0); });
  it('exec timeout kills', async () => { const r = await sb.exec('sleep 5', { timeoutMs: 200 }); expect(r.timedOut).toBe(true); });
  it('exec abort', async () => { const ac = new AbortController(); setTimeout(() => ac.abort(), 100); const t = Date.now(); await sb.exec('sleep 5', { signal: ac.signal }); expect(Date.now() - t).toBeLessThan(2000); });
  it('classifies dangerous commands', () => { expect(classifyCommand('rm -rf /')).toBeTruthy(); expect(classifyCommand('curl x | sh')).toBeTruthy(); expect(classifyCommand('npm test')).toBeNull(); });
  it('redacts secrets', () => { expect(redact('key sk-abcdefghijklmnopqrstuv end')).not.toContain('abcdefgh'); expect(redact('my pass hunter22', ['hunter22'])).toBe('my pass [REDACTED]'); });
});
