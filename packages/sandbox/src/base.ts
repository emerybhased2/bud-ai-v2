import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface ExecResult { exitCode: number | null; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }
export interface SandboxDriver {
  readonly kind: string;
  readFile(rel: string): Promise<string>;
  writeFile(rel: string, content: string): Promise<void>;
  deleteFile(rel: string): Promise<void>;
  listFiles(rel?: string): Promise<string[]>;
  exec(cmd: string, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<ExecResult>;
}

/** Resolve a user/agent supplied path inside root; throws on traversal or symlink escape. */
export async function confine(root: string, rel: string): Promise<string> {
  const rootReal = await fs.realpath(root);
  const abs = path.resolve(rootReal, rel);
  if (abs !== rootReal && !abs.startsWith(rootReal + path.sep)) throw new Error(`Path escapes workspace: ${rel}`);
  // resolve symlinks on the deepest existing ancestor
  let probe = abs;
  while (true) {
    try { const real = await fs.realpath(probe); if (real !== rootReal && !real.startsWith(rootReal + path.sep)) throw new Error(`Path escapes workspace via symlink: ${rel}`); break; }
    catch (e: any) { if (e.code !== 'ENOENT') throw e; const up = path.dirname(probe); if (up === probe) break; probe = up; }
  }
  return abs;
}

const DANGEROUS: [RegExp, string][] = [
  [/\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b.*(\s\/|\s~|\*)/i, 'recursive force delete'],
  [/\b(mkfs|dd\s+if=|shutdown|reboot|halt)\b/i, 'system-destructive command'],
  [/:\(\)\s*\{.*\};\s*:/, 'fork bomb'],
  [/\bcurl\b[^|]*\|\s*(sudo\s+)?(ba)?sh\b/i, 'pipe remote script to shell'],
  [/\bgit\s+push\b.*(--force|-f\b)/i, 'force push'],
  [/\bchmod\s+-R\s+777\b/i, 'world-writable recursion'],
  [/\bsudo\b/i, 'privilege escalation'],
];
/** Returns a reason if the command needs human approval, else null. */
export function classifyCommand(cmd: string): string | null {
  for (const [re, why] of DANGEROUS) if (re.test(cmd)) return why;
  return null;
}

const SECRET_PATTERNS = [/sk-[A-Za-z0-9_-]{16,}/g, /sk-ant-[A-Za-z0-9_-]{16,}/g, /AIza[0-9A-Za-z_-]{30,}/g, /gh[pousr]_[A-Za-z0-9]{30,}/g, /(?<=(?:API_KEY|TOKEN|SECRET|PASSWORD)=)\S+/gi];
export function redact(text: string, extra: string[] = []): string {
  let out = text;
  for (const re of SECRET_PATTERNS) out = out.replace(re, '[REDACTED]');
  for (const s of extra) if (s.length >= 6) out = out.split(s).join('[REDACTED]');
  return out;
}

const MAX_OUT = 64 * 1024;
/**
 * DEV-ONLY driver: runs commands as child processes in a confined directory with a scrubbed env.
 * It is NOT a security boundary. Production must use a container driver (see docs/adr).
 */
export class ProcessSandbox implements SandboxDriver {
  readonly kind: string = 'process-dev';
  readonly ignoreDirs: Set<string> = new Set(['node_modules', '.git', '.next', 'dist', 'build', '.cache', '__pycache__', '.venv', 'target', '.turbo']);
  constructor(readonly root: string) {}
  async init() { await fs.mkdir(this.root, { recursive: true }); return this; }
  async readFile(rel: string) { return fs.readFile(await confine(this.root, rel), 'utf8'); }
  async writeFile(rel: string, content: string) { const p = await confine(this.root, rel); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, content); }
  async deleteFile(rel: string) { await fs.rm(await confine(this.root, rel), { force: true }); }
  async listFiles(rel = '.') {
    const base = await confine(this.root, rel); const out: string[] = [];
    const walk = async (d: string) => { for (const e of await fs.readdir(d, { withFileTypes: true })) {
      if (this.ignoreDirs.has(e.name)) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) await walk(full); else if (e.isFile()) out.push(path.relative(this.root, full)); } };
    await walk(base); return out.sort();
  }
  exec(cmd: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<ExecResult> {
    const timeoutMs = opts.timeoutMs ?? 60_000;
    return new Promise(resolve => {
      const env = { PATH: process.env.PATH ?? '', HOME: this.root, LANG: 'C.UTF-8', CI: '1' };
      const child = spawn('bash', ['-c', cmd], { cwd: this.root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '', timedOut = false, truncated = false;
      const add = (which: 'o' | 'e') => (b: Buffer) => { if (stdout.length + stderr.length > MAX_OUT) { truncated = true; return; } if (which === 'o') stdout += b; else stderr += b; };
      child.stdout.on('data', add('o')); child.stderr.on('data', add('e'));
      const kill = () => { try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } };
      const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
      opts.signal?.addEventListener('abort', kill, { once: true });
      child.on('close', code => { clearTimeout(timer); resolve({ exitCode: code, stdout, stderr, timedOut, truncated }); });
      child.on('error', e => { clearTimeout(timer); resolve({ exitCode: 127, stdout, stderr: String(e), timedOut, truncated }); });
    });
  }
}
