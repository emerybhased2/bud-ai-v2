import { promises as fs } from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { spawn } from 'node:child_process';
import { classifyCommand } from '@bloom/sandbox';

/** What this machine will do on the server's behalf. Everything is confined to `root`. */
export interface DaemonPolicy {
  root: string;
  /** refuse write/exec entirely */ readOnly?: boolean;
  /** allow commands the classifier flags as dangerous (still asks `confirm` if given) */ allowDangerous?: boolean;
  /** local human confirmation for exec/write; return false to refuse */ confirm?: (what: string) => Promise<boolean> | boolean;
  maxOutput?: number; maxReadBytes?: number; maxTimeoutMs?: number;
}
export type Op = { op: 'exec'; command: string; cwd?: string; timeoutMs?: number } | { op: 'read'; path: string } | { op: 'write'; path: string; content: string } | { op: 'list'; path?: string } | { op: 'info' };

/** Resolve `p` inside the root, following symlinks, or throw. */
export async function confine(root: string, p = '.'): Promise<string> {
  const realRoot = await fs.realpath(root); const abs = path.resolve(realRoot, p);
  const inside = (x: string) => x === realRoot || x.startsWith(realRoot + path.sep);
  if (!inside(abs)) throw new Error('path escapes the allowed folder');
  // resolve the deepest existing ancestor so symlinks can't point outside
  let probe = abs; for (;;) { try { const r = await fs.realpath(probe); if (!inside(r)) throw new Error('path escapes the allowed folder'); break; } catch (e: any) { if (e.code !== 'ENOENT') throw e; const up = path.dirname(probe); if (up === probe) break; probe = up; } }
  return abs;
}
/** Minimal environment: no tokens, keys or cloud credentials leak into commands. */
export function cleanEnv(): NodeJS.ProcessEnv { const keep = ['PATH', 'HOME', 'LANG', 'TERM', 'TZ', 'USER', 'SHELL']; const env: NodeJS.ProcessEnv = {}; for (const k of keep) if (process.env[k]) env[k] = process.env[k]; env.CI = '1'; return env; }

export async function runOp(policy: DaemonPolicy, op: Op): Promise<unknown> {
  const maxOut = policy.maxOutput ?? 100_000;
  switch (op.op) {
    case 'info': return { platform: process.platform, arch: process.arch, hostname: os.hostname(), root: policy.root, readOnly: !!policy.readOnly };
    case 'list': { const d = await confine(policy.root, op.path); const ents = await fs.readdir(d, { withFileTypes: true }); return ents.slice(0, 1000).map(e => ({ name: e.name, dir: e.isDirectory() })); }
    case 'read': { const f = await confine(policy.root, op.path); const st = await fs.stat(f); if (!st.isFile()) throw new Error('not a file'); const max = policy.maxReadBytes ?? 1_000_000; const buf = await fs.readFile(f); return { content: buf.subarray(0, max).toString('utf8'), truncated: buf.length > max }; }
    case 'write': {
      if (policy.readOnly) throw new Error('this machine is in read-only mode'); const f = await confine(policy.root, op.path);
      if (policy.confirm && !(await policy.confirm(`write ${path.relative(policy.root, f)} (${op.content.length} bytes)`))) throw new Error('refused by the machine owner');
      await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, op.content); return { ok: true, bytes: Buffer.byteLength(op.content) };
    }
    case 'exec': {
      if (policy.readOnly) throw new Error('this machine is in read-only mode');
      const why = classifyCommand(op.command); if (why && !policy.allowDangerous) throw new Error(`refused: ${why}`);
      if (policy.confirm && !(await policy.confirm(`run: ${op.command}`))) throw new Error('refused by the machine owner');
      const cwd = await confine(policy.root, op.cwd); const limit = Math.min(op.timeoutMs ?? 60_000, policy.maxTimeoutMs ?? 120_000);
      return await new Promise(resolve => {
        const child = spawn('/bin/sh', ['-c', op.command], { cwd, env: cleanEnv(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] }); let out = '', truncated = false, timedOut = false;
        const add = (b: Buffer) => { if (out.length >= maxOut) { truncated = true; return; } out += b.toString('utf8'); if (out.length > maxOut) { out = out.slice(0, maxOut); truncated = true; } }; child.stdout.on('data', add); child.stderr.on('data', add);
        const killer = setTimeout(() => { timedOut = true; try { process.kill(-child.pid!, 'SIGKILL'); } catch { /* gone */ } }, limit);
        child.on('close', code => { clearTimeout(killer); resolve({ exitCode: code, output: out.slice(0, maxOut), truncated, timedOut }); });
        child.on('error', e => { clearTimeout(killer); resolve({ exitCode: -1, output: String(e.message), truncated: false, timedOut: false }); });
      });
    }
    default: throw new Error('unknown operation');
  }
}
