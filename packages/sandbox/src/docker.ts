import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { ProcessSandbox, confine, type ExecResult } from './base.js';

export interface DockerOptions {
  image?: string;
  /** 'none' = no network (default). 'internal' = isolated docker network the host can reach but with no internet (previews). 'egress' = default bridge (npm/pip installs). */
  network?: 'none' | 'internal' | 'egress';
  /** Fixed container name => persistent per-project container reused across runs/terminals. */
  name?: string;
  memory?: string; cpus?: string; pidsLimit?: number;
  /** extra `docker run` args are intentionally NOT supported: hardening flags below cannot be overridden. */
}
const IMAGE_RE = /^[a-z0-9][a-z0-9._\/-]*(:[A-Za-z0-9._-]+)?(@sha256:[a-f0-9]{64})?$/;
const UID = 1000;
const MAX_OUT = 64 * 1024;

const docker = (args: string[], timeout = 60_000) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve =>
  execFile('docker', args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err: any, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), stderr: String(stderr) })));

export async function dockerAvailable() { return (await docker(['info', '--format', '{{.ServerVersion}}'], 8000)).code === 0; }

/**
 * Runs every command inside a locked-down, long-lived container per workspace:
 * non-root user, all capabilities dropped, no-new-privileges, read-only rootfs (only /workspace and /tmp writable),
 * memory/CPU/PID limits, and no network unless explicitly enabled.
 * File operations happen on the host-side bind-mounted directory and go through `confine` (symlink-escape safe).
 * For stronger isolation (untrusted multi-tenant), run the daemon with the gVisor runtime: set DOCKER_RUNTIME=runsc.
 */
export class DockerSandbox extends ProcessSandbox {
  override readonly kind = 'docker';
  get persistent() { return !!this.o.name; }
  readonly container: string;
  private started = false;
  constructor(root: string, private o: DockerOptions = {}) {
    super(root); this.container = o.name ?? `bloom-${randomBytes(6).toString('hex')}`;
    if (o.image && !IMAGE_RE.test(o.image)) throw new Error(`Invalid image name: ${o.image}`);
  }
  async start() {
    await fs.mkdir(this.root, { recursive: true, mode: 0o777 }); await fs.chmod(this.root, 0o777);
    const o = this.o; const runtime = process.env.DOCKER_RUNTIME;
    if (o.name) { // persistent: reuse a running container, restart a stopped one
      const st = await docker(['inspect', '-f', '{{.State.Status}}', this.container]);
      if (st.code === 0) { if (st.stdout.trim() !== 'running') await docker(['start', this.container]); this.started = true; return this; }
    }
    if (o.network === 'internal') { const n = await docker(['network', 'inspect', 'bloom-internal']); if (n.code !== 0) await docker(['network', 'create', '--internal', 'bloom-internal']); }
    const args = ['run', '-d', '--init', '--name', this.container, '--label', 'bloom=1',
      '--user', `${UID}:${UID}`, '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only',
      '--tmpfs', '/tmp:rw,nosuid,size=256m', '--memory', o.memory ?? '1g', '--memory-swap', o.memory ?? '1g', '--cpus', o.cpus ?? '1', '--pids-limit', String(o.pidsLimit ?? 256),
      '--network', o.network === 'egress' ? 'bridge' : o.network === 'internal' ? 'bloom-internal' : 'none', '-e', 'HOME=/tmp', '-e', 'CI=1',
      ...(runtime ? ['--runtime', runtime] : []),
      '-v', `${await fs.realpath(this.root)}:/workspace:rw`, '-w', '/workspace',
      o.image ?? 'node:22-alpine', 'sleep', 'infinity'];
    const r = await docker(args, 120_000);
    if (r.code !== 0) throw new Error(`docker run failed: ${r.stderr.trim().slice(0, 300)}`);
    this.started = true; return this;
  }
  override async init() { return this; }
  override async writeFile(rel: string, content: string) {
    const p = await confine(this.root, rel);
    await fs.mkdir(path.dirname(p), { recursive: true, mode: 0o777 });
    // make parent dirs + file writable by the container user
    let d = path.dirname(p); const rootReal = await fs.realpath(this.root);
    while (d.startsWith(rootReal) && d !== rootReal) { await fs.chmod(d, 0o777).catch(() => {}); d = path.dirname(d); }
    await fs.writeFile(p, content); await fs.chmod(p, 0o666);
  }
  override exec(cmd: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<ExecResult> {
    if (!this.started) return Promise.resolve({ exitCode: 127, stdout: '', stderr: 'sandbox not started', timedOut: false, truncated: false });
    const timeoutMs = opts.timeoutMs ?? 60_000;
    if (this.restarting) return this.restarting.catch(() => {}).then(() => this.exec(cmd, opts));
    return new Promise(resolve => {
      const child = spawn('docker', ['exec', '-u', `${UID}`, '-w', '/workspace', this.container, 'sh', '-c', cmd], { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '', timedOut = false, truncated = false, killed = false;
      const add = (w: 'o' | 'e') => (b: Buffer) => { if (stdout.length + stderr.length > MAX_OUT) { truncated = true; return; } if (w === 'o') stdout += b; else stderr += b; };
      child.stdout.on('data', add('o')); child.stderr.on('data', add('e'));
      // killing the `docker exec` client does not stop the process in the container, so kill everything of ours inside it.
      const kill = () => { if (killed) return; killed = true; child.kill('SIGKILL'); void this.killAll(); };
      const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
      opts.signal?.addEventListener('abort', kill, { once: true });
      child.on('close', async code => {
        clearTimeout(timer);
        // PID limit exhausted (fork bomb): reset the container's processes so the sandbox stays usable. /workspace persists.
        if (!killed && /can't fork|Resource temporarily unavailable/.test(stderr)) { stderr += '\n[sandbox: process limit hit; processes were reset]'; await this.killAll(); }
        resolve({ exitCode: code, stdout, stderr, timedOut, truncated });
      });
      child.on('error', e => { clearTimeout(timer); resolve({ exitCode: 127, stdout, stderr: String(e), timedOut, truncated }); });
    });
  }
  /**
   * Kill every process in the container by restarting it (works even when the PID limit is exhausted and nothing can fork;
   * --init reaps zombies). /workspace persists. Side effect: background processes (e.g. a dev server) are stopped too.
   */
  private restarting?: Promise<unknown>;
  /** Serialised: concurrent kills share one restart, and exec() waits for it (otherwise the next command races a restarting container). */
  private killAll() { return this.restarting ??= docker(['restart', '-t', '0', this.container], 30_000).finally(() => { this.restarting = undefined; }); }
  /** IP of the container on its docker network (for the preview proxy). */
  async ip(): Promise<string | null> {
    const r = await docker(['inspect', '-f', '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}', this.container]); const v = r.stdout.trim(); return r.code === 0 && v ? v : null;
  }
  /** argv for an interactive shell (use with a PTY). */
  shellArgs(): string[] { return ['exec', '-it', '-u', `${UID}`, '-w', '/workspace', '-e', 'TERM=xterm-256color', this.container, 'sh']; }
  async destroy(removeFiles = false) {
    await docker(['rm', '-f', this.container], 30_000); this.started = false;
    if (removeFiles) await fs.rm(this.root, { recursive: true, force: true });
  }
}
