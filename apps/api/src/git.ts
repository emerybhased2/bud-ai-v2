import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@bloom/db';

export const gitRoot = () => process.env.GIT_ROOT ?? path.join(os.tmpdir(), 'bloom-git');
const MAX_ARCHIVE = 100 * 1024 * 1024;
const BRANCH_RE = /^(?!-)(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9._\/-]{1,100}(?<![\/.])$/;
export const validBranch = (b: string) => BRANCH_RE.test(b) && !b.endsWith('.lock');
const EXCLUDES = ['node_modules/', '.next/', 'dist/', 'build/', '.cache/', '__pycache__/', '.venv/', 'target/', '.turbo/', '.bloom-synced', '.env', '.env.*', '*.log'];

export class GitError extends Error { constructor(msg: string, public stderr = '', public code = 1) { super(msg); } }
export interface GitResult { stdout: string; stderr: string }

/**
 * Git for one project. SECURITY: the repository (config, hooks, objects) lives OUTSIDE the workspace directory that
 * sandboxed code can write to, so a malicious `.git/hooks` or `.git/config` planted by project code can never execute on the host.
 * Hooks are disabled and the global/system config is ignored as defence in depth.
 */
export class ProjectGit {
  readonly gitDir: string;
  constructor(private prisma: PrismaClient, readonly projectId: string, readonly workTree: string) { this.gitDir = path.join(gitRoot(), `${projectId}.git`); }

  run(args: string[], o: { env?: Record<string, string>; maxBuffer?: number; timeoutMs?: number } = {}): Promise<GitResult> {
    return new Promise((resolve, reject) => {
      execFile('git', ['--git-dir', this.gitDir, '--work-tree', this.workTree, '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'protocol.ext.allow=never', '-c', 'protocol.file.allow=always', '-c', 'core.symlinks=true', '-c', 'safe.directory=*', ...args],
        { env: { PATH: process.env.PATH ?? '', HOME: os.tmpdir(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...o.env }, maxBuffer: o.maxBuffer ?? 8 * 1024 * 1024, timeout: o.timeoutMs ?? 120_000 },
        (err: any, stdout, stderr) => err ? reject(new GitError(`git ${args[0]} failed: ${String(stderr || err.message).trim().slice(0, 500)}`, String(stderr), err.code ?? 1)) : resolve({ stdout: String(stdout), stderr: String(stderr) }));
    });
  }
  /** Create (or restore from the DB archive) the repository. */
  async ensure() {
    const exists = await fs.stat(path.join(this.gitDir, 'HEAD')).then(() => true, () => false); if (exists) return this;
    await fs.mkdir(this.gitDir, { recursive: true });
    const p = await this.prisma.project.findUnique({ where: { id: this.projectId }, select: { gitArchive: true } });
    if (p?.gitArchive) await new Promise<void>((res, rej) => { const c = execFile('tar', ['-xzf', '-', '-C', this.gitDir], err => err ? rej(err) : res()); c.stdin!.end(p.gitArchive); });
    else { await this.run(['init', '--quiet', '--initial-branch=main']); await this.run(['config', 'gc.auto', '0']); }
    await fs.mkdir(path.join(this.gitDir, 'info'), { recursive: true }); await fs.writeFile(path.join(this.gitDir, 'info', 'exclude'), EXCLUDES.join('\n') + '\n');
    return this;
  }
  /** Persist the repository into Postgres so history survives workspace/host loss. */
  async persist() {
    const buf = await new Promise<Buffer>((res, rej) => execFile('tar', ['-czf', '-', '-C', this.gitDir, '.'], { encoding: 'buffer', maxBuffer: MAX_ARCHIVE }, (e, out) => e ? rej(e) : res(out as Buffer)));
    if (buf.length > MAX_ARCHIVE) throw new GitError('repository too large to persist');
    await this.prisma.project.update({ where: { id: this.projectId }, data: { gitArchive: new Uint8Array(buf) } });
  }
  async hasCommits() { return this.run(['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false); }
  async currentBranch() { return (await this.run(['symbolic-ref', '--short', 'HEAD']).catch(() => ({ stdout: 'main' }))).stdout.trim(); }

  async status() {
    const { stdout } = await this.run(['status', '--porcelain=v1', '-z', '-uall']);
    const files = stdout.split('\0').filter(Boolean).map(e => ({ x: e[0], y: e[1], path: e.slice(3) }));
    return { branch: await this.currentBranch(), clean: files.length === 0, files };
  }
  async log(limit = 50, ref?: string) {
    if (!(await this.hasCommits())) return [];
    const { stdout } = await this.run(['log', `-n${Math.min(limit, 200)}`, '--format=%H%x1f%an%x1f%ae%x1f%aI%x1f%s', ...(ref ? [ref] : []), '--']);
    return stdout.split('\n').filter(Boolean).map(l => { const [sha, author, email, date, subject] = l.split('\x1f'); return { sha, author, email, date, subject }; });
  }
  async diff(opts: { path?: string; sha?: string } = {}) {
    let out: string;
    if (opts.sha) { if (!/^[0-9a-f]{7,40}$/.test(opts.sha)) throw new GitError('bad sha'); out = (await this.run(['show', '--format=', '--patch', opts.sha, '--'])).stdout; }
    else { await this.run(['add', '-N', '--', '.']).catch(() => {}); out = (await this.run(['diff', 'HEAD', ...(opts.path ? ['--', opts.path] : [])]).catch(() => this.run(['diff', ...(opts.path ? ['--', opts.path] : [])]))).stdout; }
    return out.length > 200_000 ? out.slice(0, 200_000) + '\n…[diff truncated]' : out;
  }
  async commit(message: string, author: { name: string; email: string }) {
    await this.run(['add', '-A']);
    if ((await this.status()).clean) throw new GitError('nothing to commit');
    const env = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
    await this.run(['commit', '-q', '-m', message, '--no-gpg-sign'], { env });
    return (await this.run(['rev-parse', 'HEAD'])).stdout.trim();
  }
  async branches() {
    const cur = await this.currentBranch();
    const { stdout } = await this.run(['for-each-ref', 'refs/heads', '--format=%(refname:short)%1f%(objectname:short)']);
    return stdout.split('\n').filter(Boolean).map(l => { const [name, sha] = l.split('\x1f'); return { name, sha, current: name === cur }; });
  }
  async createBranch(name: string, checkout: boolean) {
    if (!validBranch(name)) throw new GitError('invalid branch name');
    if (!(await this.hasCommits())) throw new GitError('commit something first');
    await this.run(['branch', name]); if (checkout) await this.checkout(name);
  }
  async checkout(branch: string, force = false) {
    if (!validBranch(branch)) throw new GitError('invalid branch name');
    if (!force && !(await this.status()).clean) throw new GitError('you have uncommitted changes; commit them or discard first');
    await this.run(['checkout', ...(force ? ['-f'] : []), branch, '--']);
  }
  async deleteBranch(name: string) { if (!validBranch(name)) throw new GitError('invalid branch name'); if (name === (await this.currentBranch())) throw new GitError('cannot delete the current branch'); await this.run(['branch', '-D', name]); }
  async merge(branch: string, author: { name: string; email: string }) {
    if (!validBranch(branch)) throw new GitError('invalid branch name');
    if (!(await this.status()).clean) throw new GitError('you have uncommitted changes; commit them first');
    const env = { GIT_AUTHOR_NAME: author.name, GIT_AUTHOR_EMAIL: author.email, GIT_COMMITTER_NAME: author.name, GIT_COMMITTER_EMAIL: author.email };
    try { await this.run(['merge', '--no-edit', '--no-gpg-sign', branch], { env }); }
    catch (e: any) { const conflicts = (await this.run(['diff', '--name-only', '--diff-filter=U']).catch(() => ({ stdout: '' }))).stdout.split('\n').filter(Boolean); await this.run(['merge', '--abort']).catch(() => {}); throw new GitError(`merge conflict in: ${conflicts.join(', ') || 'unknown files'}; merge was aborted`, '', 409); }
  }
  async discardFile(p: string) { await this.run(['checkout', 'HEAD', '--', p]).catch(async () => { await fs.rm(path.join(this.workTree, p), { force: true }); }); }

  // ---- remotes (token passed via env-config, never written to disk or argv)
  private authEnv(token: string) { const b = Buffer.from(`x-access-token:${token}`).toString('base64'); return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraHeader', GIT_CONFIG_VALUE_0: `Authorization: Basic ${b}` }; }
  async push(url: string, branch: string, token: string, force = false) {
    if (!validBranch(branch)) throw new GitError('invalid branch name'); if (!(await this.hasCommits())) throw new GitError('nothing to push: commit first');
    await this.run(['push', ...(force ? ['--force-with-lease'] : []), url, `refs/heads/${branch}:refs/heads/${branch}`], { env: this.authEnv(token), timeoutMs: 300_000 });
  }
  async fetch(url: string, branch: string, token: string, depth = 100) {
    if (!validBranch(branch)) throw new GitError('invalid branch name');
    await this.run(['fetch', '--quiet', `--depth=${depth}`, url, `+refs/heads/${branch}:refs/remotes/origin/${branch}`], { env: this.authEnv(token), timeoutMs: 300_000 });
  }
  async fastForward(branch: string) { await this.run(['merge', '--ff-only', `refs/remotes/origin/${branch}`]).catch(() => { throw new GitError('cannot fast-forward: local and remote have diverged (merge or force-push manually)', '', 409); }); }
  async checkoutRemote(branch: string) { await this.run(['checkout', '-f', '-B', branch, `refs/remotes/origin/${branch}`]); }
}
