import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { generateKeyPairSync, createVerify } from 'node:crypto';
import { unzipSync, strFromU8 } from 'fflate';
import { PrismaClient } from '@bloom/db';
import { dockerAvailable } from '@bloom/sandbox';

const root = mkdtempSync(path.join(tmpdir(), 'bloomdep-'));
Object.assign(process.env, { NODE_ENV: 'test', GIT_ROOT: path.join(root, 'git'), WORKSPACES_DIR: path.join(root, 'ws') });
const { buildApp } = await import('./app.js');
const { bundleExtras } = await import('./deploy.js');
const prisma = new PrismaClient(); const sfx = Date.now(); const dockerUp = await dockerAvailable().catch(() => false);

// ---- fake cloud APIs --------------------------------------------------------------------------------------------
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const log: { url: string; method: string; headers: any; body?: any }[] = []; const behave = { vercelFinal: 'READY', netlifySiteTaken: false };
let vercelPolls = 0; const vercelUploaded = new Set<string>(); let vercelBody: any; let netlifyDeployFiles: Record<string, string> = {}; const netlifyPut: string[] = []; let gcpUploads: { name: string; type: string; token: string }[] = []; let gcpJwtOk = false;
const fakeFetch = (async (url: any, init: any = {}) => {
  const u = new URL(String(url)); const h = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])) as any; log.push({ url: String(url), method: init.method ?? 'GET', headers: h, body: typeof init.body === 'string' ? init.body : undefined });
  const J = (o: any, s = 200) => Response.json(o, { status: s });
  if (u.host === 'api.vercel.com') {
    if (u.pathname === '/v2/user') return J({ user: { username: 'vuser' } });
    if (u.pathname === '/v2/files') { if (h.authorization !== 'Bearer vtoken-1234567890') return J({ error: { message: 'bad token' } }, 403); vercelUploaded.add(h['x-vercel-digest']); return J({}); }
    if (u.pathname === '/v13/deployments' && init.method === 'POST') { vercelBody = JSON.parse(init.body); vercelPolls = 0; return J({ id: 'dpl_1', readyState: 'QUEUED' }); }
    if (u.pathname === '/v13/deployments/dpl_1') { vercelPolls++; return J(vercelPolls < 3 ? { readyState: 'BUILDING' } : behave.vercelFinal === 'READY' ? { readyState: 'READY', url: 'my-app-abc.vercel.app' } : { readyState: 'ERROR', errorMessage: 'Build failed: vtoken-1234567890 leaked?' }); }
  }
  if (u.host === 'api.netlify.com') {
    if (u.pathname === '/api/v1/user') return J({ email: 'n@n.dev' });
    if (u.pathname === '/api/v1/sites' && init.method === 'POST') { if (behave.netlifySiteTaken && JSON.parse(init.body).name) return J({ message: 'taken' }, 422); return J({ id: 'site_1' }); }
    if (u.pathname === '/api/v1/sites/site_1/deploys') { netlifyDeployFiles = JSON.parse(init.body).files; return J({ id: 'nd_1', required: Object.values(netlifyDeployFiles).slice(0, 1), state: 'uploading' }); }
    if (u.pathname.startsWith('/api/v1/deploys/nd_1/files/')) { netlifyPut.push(decodeURIComponent(u.pathname.split('/files/')[1])); return J({}); }
    if (u.pathname === '/api/v1/deploys/nd_1') return J({ state: 'ready', ssl_url: 'https://my-site.netlify.app', deploy_ssl_url: 'https://nd1--my-site.netlify.app' });
  }
  if (u.host === 'oauth2.googleapis.com') { const jwt = new URLSearchParams(init.body).get('assertion')!; const [hd, cl, sg] = jwt.split('.'); gcpJwtOk = createVerify('RSA-SHA256').update(`${hd}.${cl}`).verify(publicKey, sg, 'base64url') && JSON.parse(Buffer.from(cl, 'base64url').toString()).iss === 'svc@proj.iam.gserviceaccount.com'; return J({ access_token: 'gcp-access-token-xyz' }); }
  if (u.host === 'storage.googleapis.com') { if (u.pathname.startsWith('/upload/')) { gcpUploads.push({ name: u.searchParams.get('name')!, type: h['content-type'], token: h.authorization }); return J({}); } return J({}); }
  return new Response('not found', { status: 404 });
}) as typeof fetch;
const s3calls: any[] = []; const fakeAws = { s3: () => ({ send: async (cmd: any) => { s3calls.push({ type: cmd.constructor.name, input: cmd.input }); if (cmd.constructor.name === 'ListObjectsV2Command') return { Contents: [{ Key: 'site/old.html' }, { Key: 'site/index.html' }] }; return {}; } }), cloudfront: () => ({ send: async (cmd: any) => { s3calls.push({ type: cmd.constructor.name, input: cmd.input }); return {}; } }) };

let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => { app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', fetchImpl: fakeFetch, deployPollMs: 5, awsFactory: fakeAws, queueName: `q-${Math.random()}` }); });
afterAll(async () => { await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@d.dev` } } }); await app.close(); await prisma.$disconnect(); rmSync(root, { recursive: true, force: true }); });
const call = (method: string, url: string, token?: string, payload?: any) => app.inject({ method: method as any, url, headers: token ? { authorization: `Bearer ${token}` } : {}, payload });
async function setup() {
  const a = (await call('POST', '/auth/register', undefined, { email: `u${Math.random().toString(36).slice(2)}${sfx}@d.dev`, password: 'password123', name: String(sfx) })).json();
  await prisma.workspace.update({ where: { id: a.workspaceId }, data: { plan: 'pro' } });
  const p = (await call('POST', `/workspaces/${a.workspaceId}/projects`, a.token, { name: 'My Site' })).json(); const put = (f: string, c: string) => call('PUT', `/projects/${p.id}/file`, a.token, { path: f, content: c });
  await put('index.html', '<h1>hi</h1>'); await put('css/site.css', 'h1{color:red}'); await put('.env', 'SECRET=abc'); return { a, p, put };
}
const deploy = async (t: string, pid: string, body: any = {}) => { const r = await call('POST', `/projects/${pid}/deployments`, t, body); if (r.statusCode !== 202) return { status: r.statusCode, body: r.json() }; for (let i = 0; i < 400; i++) { const d = (await call('GET', `/deployments/${r.json().id}`, t)).json(); if (['READY', 'FAILED'].includes(d.status)) return { status: 202, d }; await new Promise(r => setTimeout(r, 25)); } throw new Error('deploy never finished'); };
const connect = (t: string, wid: string, kind: string, body: any) => call('PUT', `/workspaces/${wid}/integrations/${kind}`, t, body);

describe('deploy targets', () => {
  it('Vercel: uploads by digest, skips .env, polls to READY, never exposes the token', async () => {
    const { a, p } = await setup(); log.length = 0; vercelUploaded.clear();
    expect((await deploy(a.token, p.id)).status).toBe(400); // no target configured
    await call('PUT', `/projects/${p.id}/deploy-config`, a.token, { target: 'vercel' });
    expect((await deploy(a.token, p.id)).body.error).toContain('not connected');
    expect((await connect(a.token, a.workspaceId, 'vercel', { token: 'vtoken-1234567890' })).json().meta).toEqual({ username: 'vuser' });
    const r = await deploy(a.token, p.id); expect(r.d.status).toBe('READY'); expect(r.d.url).toBe('https://my-app-abc.vercel.app'); expect(r.d.logs).toContain('Skipped 1 .env');
    expect(vercelBody.files.map((f: any) => f.file).sort()).toEqual(['css/site.css', 'index.html']); expect(vercelBody.target).toBe('production'); expect(vercelBody.name).toMatch(/^my-site-[a-z0-9]{6}$/); expect(vercelUploaded.size).toBe(2);
    expect(JSON.stringify((await call('GET', `/workspaces/${a.workspaceId}/integrations`, a.token)).json())).not.toContain('vtoken-1234567890');
    // failure path: error message is surfaced and secrets are redacted from logs
    behave.vercelFinal = 'ERROR'; const f = await deploy(a.token, p.id); behave.vercelFinal = 'READY';
    expect(f.d.status).toBe('FAILED'); expect(f.d.logs).toContain('Build failed'); expect(f.d.logs).not.toContain('vtoken-1234567890'); expect(f.d.logs).toContain('[REDACTED]');
    expect((await call('GET', `/projects/${p.id}/deployments`, a.token)).json()).toHaveLength(2);
  });
  it('Netlify: digest deploy uploads only required files, creates site once and reuses it', async () => {
    const { a, p } = await setup(); netlifyPut.length = 0; behave.netlifySiteTaken = true;
    await connect(a.token, a.workspaceId, 'netlify', { token: 'ntoken-1234567890' }); await call('PUT', `/projects/${p.id}/deploy-config`, a.token, { target: 'netlify' });
    const r = await deploy(a.token, p.id); expect(r.d).toMatchObject({ status: 'READY', url: 'https://my-site.netlify.app' });
    expect(Object.keys(netlifyDeployFiles).sort()).toEqual(['/css/site.css', '/index.html']); expect(netlifyPut).toHaveLength(1);
    expect((await call('GET', `/projects/${p.id}/deploy-config`, a.token)).json().netlifySiteId).toBe('site_1');
    log.length = 0; await deploy(a.token, p.id); expect(log.some(l => l.url.endsWith('/api/v1/sites') && l.method === 'POST')).toBe(false); // second deploy reuses the site
    behave.netlifySiteTaken = false;
  });
  it('AWS S3: puts objects with content types, website config, prune + CloudFront invalidation', async () => {
    const { a, p } = await setup(); s3calls.length = 0;
    expect((await connect(a.token, a.workspaceId, 'aws', { accessKeyId: 'AKIA1234567890ABCD', secretAccessKey: 'secret-secret-secret-1234', region: 'eu-central-1' })).statusCode).toBe(200);
    await call('PUT', `/projects/${p.id}/deploy-config`, a.token, { target: 'aws', bucket: 'my-site-bucket', prefix: 'site', pruneStale: true, distributionId: 'E123' });
    const r = await deploy(a.token, p.id); expect(r.d.status).toBe('READY'); expect(r.d.url).toBe('http://my-site-bucket.s3-website.eu-central-1.amazonaws.com/site/');
    const puts = s3calls.filter(c => c.type === 'PutObjectCommand').map(c => [c.input.Key, c.input.ContentType]); expect(puts).toContainEqual(['site/index.html', 'text/html; charset=utf-8']); expect(puts).toContainEqual(['site/css/site.css', 'text/css; charset=utf-8']);
    expect(s3calls.find(c => c.type === 'DeleteObjectsCommand').input.Delete.Objects).toEqual([{ Key: 'site/old.html' }]); expect(s3calls.some(c => c.type === 'CreateInvalidationCommand' && c.input.DistributionId === 'E123')).toBe(true);
    await call('PUT', `/projects/${p.id}/deploy-config`, a.token, { target: 'aws' }); expect((await deploy(a.token, p.id)).d.logs).toContain('set a bucket');
  });
  it('GCP: signs a valid service-account JWT, uploads objects with bearer token', async () => {
    const { a, p } = await setup(); gcpUploads = []; gcpJwtOk = false;
    expect((await connect(a.token, a.workspaceId, 'gcp', { serviceAccountJson: JSON.stringify({ client_email: 'svc@proj.iam.gserviceaccount.com', private_key: privateKey, project_id: 'proj' }) })).json().hint).toBe('svc@proj.iam.gserviceaccount.com');
    await call('PUT', `/projects/${p.id}/deploy-config`, a.token, { target: 'gcp', bucket: 'my-gcs-bucket' });
    const r = await deploy(a.token, p.id); expect(r.d.status).toBe('READY'); expect(r.d.url).toBe('https://storage.googleapis.com/my-gcs-bucket/index.html'); expect(gcpJwtOk).toBe(true);
    expect(gcpUploads.map(u => u.name).sort()).toEqual(['css/site.css', 'index.html']); expect(gcpUploads[0].token).toBe('Bearer gcp-access-token-xyz'); expect(gcpUploads.find(u => u.name === 'index.html')!.type).toContain('text/html');
  });
  it('validation, permissions, tenancy and in-progress guard', async () => {
    const { a, p } = await setup(); const o = (await call('POST', '/auth/register', undefined, { email: `out${sfx}@d.dev`, password: 'password123' })).json();
    expect((await call('PUT', `/projects/${p.id}/deploy-config`, a.token, { target: 'vercel', outputDir: '../etc' })).statusCode).toBe(400);
    expect((await call('PUT', `/projects/${p.id}/deploy-config`, a.token, { target: 'ftp' })).statusCode).toBe(400);
    expect((await call('PUT', `/projects/${p.id}/deploy-config`, o.token, { target: 'vercel' })).statusCode).toBe(404);
    await call('POST', `/workspaces/${a.workspaceId}/members`, a.token, { email: `out${sfx}@d.dev`, role: 'VIEWER' });
    expect((await call('PUT', `/projects/${p.id}/deploy-config`, o.token, { target: 'vercel' })).statusCode).toBe(403); expect((await call('POST', `/projects/${p.id}/deployments`, o.token, { target: 'vercel' })).statusCode).toBe(403);
    await connect(a.token, a.workspaceId, 'vercel', { token: 'vtoken-1234567890' }); await call('PUT', `/projects/${p.id}/deploy-config`, a.token, { target: 'vercel' });
    const first = await call('POST', `/projects/${p.id}/deployments`, a.token, {}); expect(first.statusCode).toBe(202); expect((await call('POST', `/projects/${p.id}/deployments`, a.token, {})).statusCode).toBe(409);
  });
  it('self-host bundle: Dockerfile + compose + docs (nginx for static, node when package.json has start)', async () => {
    const { a, p, put } = await setup(); const z1 = unzipSync(new Uint8Array((await call('GET', `/projects/${p.id}/deploy/bundle`, a.token)).rawPayload));
    expect(Object.keys(z1)).toEqual(expect.arrayContaining(['index.html', 'Dockerfile', 'docker-compose.yml', 'DEPLOY.md', '.dockerignore'])); expect(Object.keys(z1)).not.toContain('.env'); expect(strFromU8(z1['Dockerfile'])).toContain('nginx');
    await put('package.json', '{"scripts":{"start":"node s.js"}}'); await put('Dockerfile', 'FROM scratch'); const z2 = unzipSync(new Uint8Array((await call('GET', `/projects/${p.id}/deploy/bundle`, a.token)).rawPayload));
    expect(strFromU8(z2['Dockerfile'])).toBe('FROM scratch'); // never overwrites the project's own
    expect(bundleExtras(['package.json'], { scripts: { start: 'x' } })['Dockerfile']).toContain('npm');
  });
});

(dockerUp ? describe : describe.skip)('build step in the sandbox', () => {
  it('runs the build in the container, deploys only outputDir, ignores planted symlinks', async () => {
    process.env.SANDBOX_DRIVER = 'docker'; process.env.SANDBOX_NETWORK = 'internal';
    const app2 = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', fetchImpl: fakeFetch, deployPollMs: 5, queueName: `q-${Math.random()}`, reapIntervalMs: 0 });
    try {
      const a = (await app2.inject({ method: 'POST', url: '/auth/register', payload: { email: `b${Math.random().toString(36).slice(2)}${sfx}@d.dev`, password: 'password123', name: String(sfx) } })).json(); const h = { authorization: `Bearer ${a.token}` };
      const p = (await app2.inject({ method: 'POST', url: `/workspaces/${a.workspaceId}/projects`, headers: h, payload: { name: 'built' } })).json();
      await app2.inject({ method: 'PUT', url: `/projects/${p.id}/file`, headers: h, payload: { path: 'src/index.html', content: '<h1>built!</h1>' } });
      await app2.inject({ method: 'PUT', url: `/workspaces/${a.workspaceId}/integrations/vercel`, headers: h, payload: { token: 'vtoken-1234567890' } });
      await app2.inject({ method: 'PUT', url: `/projects/${p.id}/deploy-config`, headers: h, payload: { target: 'vercel', buildCommand: 'mkdir -p dist && cp src/index.html dist/index.html && echo compiled > dist/app.js && ln -s /etc/hostname dist/leak.txt', outputDir: 'dist' } });
      log.length = 0; const r = await app2.inject({ method: 'POST', url: `/projects/${p.id}/deployments`, headers: h, payload: {} }); const id = r.json().id; let d: any;
      for (let i = 0; i < 400; i++) { d = (await app2.inject({ method: 'GET', url: `/deployments/${id}`, headers: h })).json(); if (['READY', 'FAILED'].includes(d.status)) break; await new Promise(r => setTimeout(r, 100)); }
      expect(d.status).toBe('READY'); expect(vercelBody.files.map((f: any) => f.file).sort()).toEqual(['app.js', 'index.html']); expect(d.logs).toContain('$ mkdir -p dist');
      // failing build is reported, not deployed
      await app2.inject({ method: 'PUT', url: `/projects/${p.id}/deploy-config`, headers: h, payload: { target: 'vercel', buildCommand: 'echo oops >&2; exit 3' } });
      const r2 = await app2.inject({ method: 'POST', url: `/projects/${p.id}/deployments`, headers: h, payload: {} }); for (let i = 0; i < 400; i++) { d = (await app2.inject({ method: 'GET', url: `/deployments/${r2.json().id}`, headers: h })).json(); if (['READY', 'FAILED'].includes(d.status)) break; await new Promise(r => setTimeout(r, 100)); }
      expect(d.status).toBe('FAILED'); expect(d.logs).toContain('build failed (exit 3)');
      (await import('node:child_process')).execSync(`docker rm -f bloom-p-${p.id}`, { stdio: 'ignore' });
    } finally { delete process.env.SANDBOX_DRIVER; await app2.close(); }
  }, 120000);
});
