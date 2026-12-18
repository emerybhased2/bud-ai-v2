import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, readFileSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
import { unzipSync, strFromU8 } from 'fflate';
import { PrismaClient } from '@bloom/db';

const root = mkdtempSync(path.join(tmpdir(), 'bloomgit-'));
Object.assign(process.env, { NODE_ENV: 'test', GIT_ROOT: path.join(root, 'git'), WORKSPACES_DIR: path.join(root, 'ws'), GITHUB_GIT_BASE: `file://${root}/remotes` });
const { buildApp } = await import('./app.js');
const prisma = new PrismaClient(); const sfx = Date.now();
const prs: any[] = [];
const fakeFetch = (async (url: any, init: any) => {
  const u = String(url);
  if (u === 'https://api.github.com/user') return Response.json({ login: 'octo' });
  if (u === 'https://api.github.com/user/repos') { const b = JSON.parse(init.body); execFileSync('git', ['init', '--bare', '-q', '--initial-branch=main', `${root}/remotes/octo/${b.name}.git`].filter(Boolean), { stdio: 'ignore' }); return Response.json({ full_name: `octo/${b.name}` }); }
  if (u.endsWith('/pulls')) { prs.push(JSON.parse(init.body)); return Response.json({ html_url: 'https://github.com/octo/x/pull/7', number: 7 }); }
  return new Response('{}', { status: 404 });
}) as typeof fetch;
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => { mkdirSync(`${root}/remotes/octo`, { recursive: true }); app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', fetchImpl: fakeFetch, queueName: `q-${Math.random()}`, inlineWorker: false }); });
afterAll(async () => { await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@g.dev` } } }); await app.close(); await prisma.$disconnect(); rmSync(root, { recursive: true, force: true }); });
const call = (method: string, url: string, token?: string, payload?: any) => app.inject({ method: method as any, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
async function setup(plan = 'pro') {
  const a = (await call('POST', '/auth/register', undefined, { email: `u${Math.random().toString(36).slice(2)}${sfx}@g.dev`, password: 'password123', name: `Dev ${sfx}` })).json();
  await prisma.workspace.update({ where: { id: a.workspaceId }, data: { plan } });
  const p = (await call('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'g' })).json(); return { a, p };
}
const put = (t: string, pid: string, path_: string, content: string) => call('PUT', `/projects/${pid}/file`, t, { path: path_, content });

describe('git', () => {
  it('status → commit → log → diff → branches → merge → conflict abort', async () => {
    const { a, p } = await setup(); const t = a.token;
    await put(t, p.id, 'a.txt', 'one\n'); await put(t, p.id, 'src/b.js', 'x');
    let st = (await call('GET', `/projects/${p.id}/git/status`, t)).json(); expect(st.clean).toBe(false); expect(st.files.map((f: any) => f.path).sort()).toEqual(['a.txt', 'src/b.js']);
    expect((await call('POST', `/projects/${p.id}/git/commit`, t, { message: '' })).statusCode).toBe(400);
    const c1 = (await call('POST', `/projects/${p.id}/git/commit`, t, { message: 'initial' })).json(); expect(c1.sha).toMatch(/^[0-9a-f]{40}$/);
    expect((await call('POST', `/projects/${p.id}/git/commit`, t, { message: 'again' })).statusCode).toBe(400); // nothing to commit
    expect((await call('GET', `/projects/${p.id}/git/status`, t)).json().clean).toBe(true);
    const log = (await call('GET', `/projects/${p.id}/git/log`, t)).json(); expect(log).toHaveLength(1); expect(log[0]).toMatchObject({ subject: 'initial', author: `Dev ${sfx}` });
    await put(t, p.id, 'a.txt', 'one\ntwo\n'); await put(t, p.id, 'new.md', 'hello');
    const d = (await call('GET', `/projects/${p.id}/git/diff`, t)).json().diff; expect(d).toContain('+two'); expect(d).toContain('new.md');
    expect((await call('GET', `/projects/${p.id}/git/diff?path=../x`, t)).statusCode).toBe(400);
    expect((await call('POST', `/projects/${p.id}/git/checkout`, t, { branch: 'main' })).statusCode).toBe(400); // dirty tree: refuse even for the current branch
  });
  it('dirty checkout refused; feature branch isolates changes; merge works; conflicts abort cleanly', async () => {
    const { a, p } = await setup(); const t = a.token; const file = async (pth: string) => (await call('GET', `/projects/${p.id}/file?path=${pth}`, t));
    await put(t, p.id, 'f.txt', 'base\n'); await call('POST', `/projects/${p.id}/git/commit`, t, { message: 'base' });
    expect((await call('POST', `/projects/${p.id}/git/branches`, t, { name: 'bad..name' })).statusCode).toBe(400); expect((await call('POST', `/projects/${p.id}/git/branches`, t, { name: '-x' })).statusCode).toBe(400);
    expect((await call('POST', `/projects/${p.id}/git/branches`, t, { name: 'feature', checkout: true })).statusCode).toBe(200);
    await put(t, p.id, 'f.txt', 'feature change\n'); await put(t, p.id, 'only-feature.txt', 'f'); await call('POST', `/projects/${p.id}/git/commit`, t, { message: 'feat' });
    await put(t, p.id, 'dirty.txt', 'wip');
    expect((await call('POST', `/projects/${p.id}/git/checkout`, t, { branch: 'main' })).statusCode).toBe(400); // uncommitted changes
    await call('POST', `/projects/${p.id}/git/discard`, t, { path: 'dirty.txt' }); expect((await file('dirty.txt')).statusCode).toBe(404);
    expect((await call('POST', `/projects/${p.id}/git/checkout`, t, { branch: 'main' })).statusCode).toBe(200);
    expect((await file('f.txt')).json().content).toBe('base\n'); expect((await file('only-feature.txt')).statusCode).toBe(404); // worktree + DB follow the branch
    expect((await call('GET', `/projects/${p.id}/git/branches`, t)).json().map((b: any) => `${b.name}${b.current ? '*' : ''}`).sort()).toEqual(['feature', 'main*']);
    expect((await call('POST', `/projects/${p.id}/git/merge`, t, { branch: 'feature' })).statusCode).toBe(200);
    expect((await file('f.txt')).json().content).toBe('feature change\n'); expect((await file('only-feature.txt')).statusCode).toBe(200);
    // conflict: diverge both branches on the same line
    await call('POST', `/projects/${p.id}/git/branches`, t, { name: 'x1', checkout: true }); await put(t, p.id, 'f.txt', 'x1 version\n'); await call('POST', `/projects/${p.id}/git/commit`, t, { message: 'x1' });
    await call('POST', `/projects/${p.id}/git/checkout`, t, { branch: 'main' }); await put(t, p.id, 'f.txt', 'main version\n'); await call('POST', `/projects/${p.id}/git/commit`, t, { message: 'main' });
    const m = await call('POST', `/projects/${p.id}/git/merge`, t, { branch: 'x1' }); expect(m.statusCode).toBe(409); expect(m.json().error).toContain('f.txt');
    expect((await file('f.txt')).json().content).toBe('main version\n'); expect((await call('GET', `/projects/${p.id}/git/status`, t)).json().clean).toBe(true);
    expect((await call('DELETE', `/projects/${p.id}/git/branches/x1`, t)).statusCode).toBe(200);
  });
  it('history survives losing the on-disk repo (restored from Postgres)', async () => {
    const { a, p } = await setup(); await put(a.token, p.id, 'k.txt', '1'); await call('POST', `/projects/${p.id}/git/commit`, a.token, { message: 'persist me' });
    rmSync(path.join(process.env.GIT_ROOT!, `${p.id}.git`), { recursive: true, force: true }); rmSync(path.join(process.env.WORKSPACES_DIR!, p.id), { recursive: true, force: true });
    const log = (await call('GET', `/projects/${p.id}/git/log`, a.token)).json(); expect(log[0].subject).toBe('persist me');
    expect((await call('GET', `/projects/${p.id}/git/status`, a.token)).json().clean).toBe(true);
  });
  it('SECURITY: hooks/config planted in the workspace by project code never execute on the host', async () => {
    const { a, p } = await setup(); const t = a.token; await put(t, p.id, 'x.txt', '1'); await call('GET', `/projects/${p.id}/git/status`, t);
    const ws = path.join(process.env.WORKSPACES_DIR!, p.id); const pwned = path.join(root, `pwned-${sfx}`);
    mkdirSync(path.join(ws, '.git/hooks'), { recursive: true });
    for (const h of ['pre-commit', 'post-commit', 'commit-msg']) { writeFileSync(path.join(ws, '.git/hooks', h), `#!/bin/sh\ntouch ${pwned}\n`, { mode: 0o755 }); }
    writeFileSync(path.join(ws, '.git/config'), `[core]\n\tfsmonitor = touch ${pwned}\n\thooksPath = ${ws}/.git/hooks\n[alias]\n\tstatus = !touch ${pwned}\n`);
    writeFileSync(path.join(ws, '.gitattributes'), '* filter=evil\n'); writeFileSync(path.join(ws, '.git-evil'), 'x');
    await put(t, p.id, 'y.txt', '2'); expect((await call('POST', `/projects/${p.id}/git/commit`, t, { message: 'with traps' })).statusCode).toBe(200);
    await call('GET', `/projects/${p.id}/git/status`, t); await call('GET', `/projects/${p.id}/git/diff`, t);
    expect(existsSync(pwned)).toBe(false);
  });
  it('RBAC: viewers read but cannot commit; other tenants get 404', async () => {
    const { a, p } = await setup(); const v = (await call('POST', '/auth/register', undefined, { email: `viewer${sfx}@g.dev`, password: 'password123' })).json(); const o = (await call('POST', '/auth/register', undefined, { email: `outsider${sfx}@g.dev`, password: 'password123' })).json();
    await call('POST', `/workspaces/${a.workspaceId}/members`, a.token, { email: `viewer${sfx}@g.dev`, role: 'VIEWER' }); await put(a.token, p.id, 'a', '1');
    expect((await call('GET', `/projects/${p.id}/git/status`, v.token)).statusCode).toBe(200); expect((await call('POST', `/projects/${p.id}/git/commit`, v.token, { message: 'x' })).statusCode).toBe(403);
    expect((await call('GET', `/projects/${p.id}/git/status`, o.token)).statusCode).toBe(404); expect((await call('GET', `/projects/${p.id}/export.zip`, o.token)).statusCode).toBe(404);
  });
});

describe('export + GitHub sync', () => {
  it('exports a ZIP with every file', async () => {
    const { a, p } = await setup(); await put(a.token, p.id, 'a/b.txt', 'bee'); await put(a.token, p.id, 'c.json', '{"k":1}');
    const r = await call('GET', `/projects/${p.id}/export.zip`, a.token); expect(r.headers['content-type']).toBe('application/zip'); expect(r.headers['content-disposition']).toContain('.zip');
    const z = unzipSync(new Uint8Array(r.rawPayload)); expect(Object.keys(z).sort()).toEqual(['a/b.txt', 'c.json']); expect(strFromU8(z['a/b.txt'])).toBe('bee');
  });
  it('connect → create repo → commit → push → import into a new project → pull remote changes → PR; token never persisted in git config', async () => {
    const { a, p } = await setup(); const t = a.token; const wid = a.workspaceId;
    expect((await call('POST', `/projects/${p.id}/git/push`, t, {})).statusCode).toBe(400); // not linked
    expect((await call('PUT', `/workspaces/${wid}/integrations/github`, t, { token: 'ghp_' + 'a'.repeat(30) })).json().meta).toEqual({ login: 'octo' });
    expect(JSON.stringify((await call('GET', `/workspaces/${wid}/integrations`, t)).json())).not.toContain('aaaaaaaa');
    expect((await call('PUT', `/projects/${p.id}/github`, t, { create: `app${sfx}` })).json().repo).toBe(`octo/app${sfx}`);
    await put(t, p.id, 'index.html', '<h1>hi</h1>'); await put(t, p.id, 'README.md', '# app'); await call('POST', `/projects/${p.id}/git/commit`, t, { message: 'first' });
    expect((await call('POST', `/projects/${p.id}/git/push`, t, {})).statusCode).toBe(200);
    const remote = `${root}/remotes/octo/app${sfx}.git`; expect(execFileSync('git', ['--git-dir', remote, 'log', '--format=%s', 'main']).toString().trim()).toBe('first');
    expect(readFileSync(path.join(process.env.GIT_ROOT!, `${p.id}.git/config`), 'utf8')).not.toContain('ghp_');
    // import the repo as a brand-new project
    const imp = await call('POST', `/workspaces/${wid}/projects/import-github`, t, { repo: `octo/app${sfx}` }); expect(imp.statusCode).toBe(201); expect(imp.json().files).toBe(2);
    const p2 = imp.json().id; expect((await call('GET', `/projects/${p2}/file?path=index.html`, t)).json().content).toBe('<h1>hi</h1>');
    expect((await call('GET', `/projects/${p2}/git/log`, t)).json()[0].subject).toBe('first');
    // someone pushes to the remote; pull fast-forwards project 2
    const clone = path.join(root, `clone${sfx}`); execFileSync('git', ['clone', '-q', remote, clone]); writeFileSync(path.join(clone, 'new.txt'), 'from remote');
    execFileSync('git', ['-C', clone, '-c', 'user.name=r', '-c', 'user.email=r@r', 'add', '-A']); execFileSync('git', ['-C', clone, '-c', 'user.name=r', '-c', 'user.email=r@r', 'commit', '-qm', 'remote change']); execFileSync('git', ['-C', clone, 'push', '-q', 'origin', 'main']);
    expect((await call('POST', `/projects/${p2}/git/pull`, t)).statusCode).toBe(200); expect((await call('GET', `/projects/${p2}/file?path=new.txt`, t)).json().content).toBe('from remote');
    // diverged local → pull refuses
    await put(t, p2, 'local.txt', 'l'); await call('POST', `/projects/${p2}/git/commit`, t, { message: 'local' });
    execFileSync('git', ['-C', clone, '-c', 'user.name=r', '-c', 'user.email=r@r', 'commit', '--allow-empty', '-qm', 'r2']); execFileSync('git', ['-C', clone, 'push', '-q', 'origin', 'main']);
    expect((await call('POST', `/projects/${p2}/git/pull`, t)).statusCode).toBe(409);
    // PR via GitHub API
    expect((await call('POST', `/projects/${p.id}/github/pr`, t, { title: 'Add stuff', head: 'feature', base: 'main' })).json()).toEqual({ url: 'https://github.com/octo/x/pull/7', number: 7 }); expect(prs[0]).toMatchObject({ head: 'feature', base: 'main' });
    expect((await call('POST', `/workspaces/${wid}/projects/import-github`, t, { repo: `octo/missing${sfx}` })).statusCode).toBe(400);
    expect(await prisma.project.count({ where: { workspaceId: wid, name: `missing${sfx}` } })).toBe(0); // failed import leaves nothing behind
  });
  it('integrations reject bad credentials and non-admins', async () => {
    const { a } = await setup(); const m = (await call('POST', '/auth/register', undefined, { email: `mem${sfx}@g.dev`, password: 'password123' })).json(); await call('POST', `/workspaces/${a.workspaceId}/members`, a.token, { email: `mem${sfx}@g.dev`, role: 'MEMBER' });
    expect((await call('PUT', `/workspaces/${a.workspaceId}/integrations/github`, m.token, { token: 'ghp_' + 'b'.repeat(30) })).statusCode).toBe(403);
    expect((await call('PUT', `/workspaces/${a.workspaceId}/integrations/gcp`, a.token, { serviceAccountJson: '{"nope":1}' })).statusCode).toBe(400);
    expect((await call('PUT', `/workspaces/${a.workspaceId}/integrations/bogus`, a.token, {})).statusCode).toBe(400);
  });
});
