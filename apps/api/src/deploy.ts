import { createHash, createSign } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { S3Client, PutObjectCommand, PutBucketWebsiteCommand, CreateBucketCommand, HeadBucketCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { CloudFrontClient, CreateInvalidationCommand } from '@aws-sdk/client-cloudfront';

export const deployConfigSchema = z.object({
  target: z.enum(['vercel', 'netlify', 'aws', 'gcp']),
  installCommand: z.string().max(500).optional(), buildCommand: z.string().max(500).optional(),
  /** directory (relative to the project root) whose contents are published; default: project root */
  outputDir: z.string().max(200).regex(/^(?!\/)(?!.*\.\.)[\w./-]*$/, 'invalid directory').optional(),
  production: z.boolean().default(true),
  framework: z.string().max(50).optional(),
  netlifySiteId: z.string().max(100).optional(),
  bucket: z.string().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/).optional(), prefix: z.string().max(100).regex(/^[\w./-]*$/).default(''),
  createBucket: z.boolean().default(false), pruneStale: z.boolean().default(false), distributionId: z.string().max(50).optional(), publicUrl: z.string().url().optional(),
});
export type DeployConfig = z.infer<typeof deployConfigSchema>;

export interface DeployFile { path: string; data: Buffer; sha1: string; size: number }
export interface TargetCtx { files: DeployFile[]; creds: any; cfg: DeployConfig; slug: string; log: (s: string) => void; fetch: typeof fetch; pollMs: number; saveConfig: (patch: Partial<DeployConfig>) => Promise<void>; aws?: { s3: (c: any) => any; cloudfront: (c: any) => any } }
export type Target = (ctx: TargetCtx) => Promise<{ url: string }>;

const MIME: Record<string, string> = { html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8', woff: 'font/woff', woff2: 'font/woff2', map: 'application/json', xml: 'application/xml', wasm: 'application/wasm' };
export const mimeOf = (p: string) => MIME[p.split('.').pop()!.toLowerCase()] ?? 'application/octet-stream';
export const sha1 = (b: Buffer) => createHash('sha1').update(b).digest('hex');
export const slugify = (name: string, id: string) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'project'}-${id.slice(-6).toLowerCase()}`;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const MAX_FILES = 5000, MAX_BYTES = 100 * 1024 * 1024;

export function toDeployFiles(entries: [string, Buffer][]): DeployFile[] {
  if (entries.length === 0) throw new Error('nothing to deploy: the project has no files');
  if (entries.length > MAX_FILES) throw new Error(`too many files (${entries.length} > ${MAX_FILES})`);
  const total = entries.reduce((n, [, b]) => n + b.length, 0); if (total > MAX_BYTES) throw new Error(`deployment too large (${Math.round(total / 1e6)} MB > 100 MB)`);
  return entries.map(([p, data]) => ({ path: p, data, sha1: sha1(data), size: data.length }));
}
/** Read a directory tree from the host workspace without ever following symlinks (project code could plant links to host files). */
export async function collectDir(root: string, sub = ''): Promise<[string, Buffer][]> {
  const base = path.resolve(root, sub); const rootReal = await fs.realpath(root); const baseReal = await fs.realpath(base).catch(() => null);
  if (!baseReal || (baseReal !== rootReal && !baseReal.startsWith(rootReal + path.sep))) throw new Error(`output directory not found: ${sub || '.'}`);
  const out: [string, Buffer][] = [];
  const walk = async (dir: string) => { for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.isSymbolicLink()) continue; if (['node_modules', '.git', '.bloom-synced'].includes(e.name)) continue;
    const full = path.join(dir, e.name); if (e.isDirectory()) await walk(full); else if (e.isFile()) out.push([path.relative(baseReal, full).split(path.sep).join('/'), await fs.readFile(full)]);
    if (out.length > MAX_FILES) throw new Error('too many files'); } };
  await walk(baseReal); return out;
}

async function json(r: Response, what: string) { const t = await r.text(); let j: any = {}; try { j = t ? JSON.parse(t) : {}; } catch { /* non-json */ } if (!r.ok) throw new Error(`${what} failed (HTTP ${r.status}): ${(j.error?.message ?? j.message ?? t).toString().slice(0, 300)}`); return j; }

// ---------------------------------------------------------------- Vercel
export const vercel: Target = async ({ files, creds, cfg, slug, log, fetch, pollMs }) => {
  const q = creds.teamId ? `?teamId=${encodeURIComponent(creds.teamId)}` : ''; const H = { authorization: `Bearer ${creds.token}` };
  log(`Uploading ${files.length} files to Vercel…`);
  for (const f of files) { const r = await fetch(`https://api.vercel.com/v2/files${q}`, { method: 'POST', headers: { ...H, 'content-type': 'application/octet-stream', 'x-vercel-digest': f.sha1, 'content-length': String(f.size) }, body: new Uint8Array(f.data) }); if (!r.ok && r.status !== 409) await json(r, `upload ${f.path}`); }
  const body: any = { name: slug, files: files.map(f => ({ file: f.path, sha: f.sha1, size: f.size })), ...(cfg.production ? { target: 'production' } : {}), ...(cfg.framework !== undefined ? { projectSettings: { framework: cfg.framework } } : {}) };
  const dep = await json(await fetch(`https://api.vercel.com/v13/deployments${q ? q + '&' : '?'}skipAutoDetectionConfirmation=1`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify(body) }), 'create deployment');
  log(`Deployment ${dep.id} created (${dep.readyState ?? 'QUEUED'}); waiting for it to build…`);
  for (let i = 0; i < 300; i++) {
    const d = await json(await fetch(`https://api.vercel.com/v13/deployments/${dep.id}${q}`, { headers: H }), 'poll deployment');
    if (d.readyState === 'READY') return { url: `https://${d.url}` };
    if (d.readyState === 'ERROR' || d.readyState === 'CANCELED') throw new Error(`Vercel build ${d.readyState}: ${d.errorMessage ?? 'see the Vercel dashboard for logs'}`);
    await sleep(pollMs);
  }
  throw new Error('timed out waiting for Vercel');
};

// ---------------------------------------------------------------- Netlify
export const netlify: Target = async ({ files, creds, cfg, slug, log, fetch, pollMs, saveConfig }) => {
  const H = { authorization: `Bearer ${creds.token}` }; const A = 'https://api.netlify.com/api/v1';
  let siteId = cfg.netlifySiteId;
  if (!siteId) {
    let r = await fetch(`${A}/sites`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ name: slug }) });
    if (r.status === 422) r = await fetch(`${A}/sites`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: '{}' }); // name taken
    siteId = (await json(r, 'create site')).id; await saveConfig({ netlifySiteId: siteId }); log(`Created Netlify site ${siteId}`);
  }
  const fmap = Object.fromEntries(files.map(f => ['/' + f.path, f.sha1]));
  const dep = await json(await fetch(`${A}/sites/${siteId}/deploys`, { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ files: fmap, draft: !cfg.production }) }), 'create deploy');
  const need = new Set<string>(dep.required ?? []); const todo = files.filter(f => need.has(f.sha1)); log(`Netlify needs ${todo.length}/${files.length} files`);
  const seen = new Set<string>();
  for (const f of todo) { if (seen.has(f.sha1) && files.filter(x => x.sha1 === f.sha1).length > 1) { /* identical content is uploaded once per path */ } seen.add(f.sha1);
    await json(await fetch(`${A}/deploys/${dep.id}/files/${f.path.split('/').map(encodeURIComponent).join('/')}`, { method: 'PUT', headers: { ...H, 'content-type': 'application/octet-stream' }, body: new Uint8Array(f.data) }), `upload ${f.path}`); }
  for (let i = 0; i < 300; i++) {
    const d = await json(await fetch(`${A}/deploys/${dep.id}`, { headers: H }), 'poll deploy');
    if (d.state === 'ready') return { url: cfg.production ? (d.ssl_url ?? d.url) : (d.deploy_ssl_url ?? d.ssl_url) };
    if (d.state === 'error') throw new Error(`Netlify deploy failed: ${d.error_message ?? 'unknown error'}`);
    await sleep(pollMs);
  }
  throw new Error('timed out waiting for Netlify');
};

// ---------------------------------------------------------------- AWS S3 (+ optional CloudFront invalidation)
export const defaultAws = { s3: (c: any) => new S3Client({ region: c.region, credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } }), cloudfront: (c: any) => new CloudFrontClient({ region: 'us-east-1', credentials: { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey } }) };
const LEGACY_DASH = new Set(['us-east-1', 'us-west-1', 'us-west-2', 'ap-southeast-1', 'ap-southeast-2', 'ap-northeast-1', 'eu-west-1', 'sa-east-1']);
export const aws: Target = async ({ files, creds, cfg, log, aws: factory = defaultAws }) => {
  if (!cfg.bucket) throw new Error('set a bucket in the deploy settings'); const s3 = factory.s3(creds); const Bucket = cfg.bucket; const pre = cfg.prefix ? cfg.prefix.replace(/\/?$/, '/') : '';
  const exists = await s3.send(new HeadBucketCommand({ Bucket })).then(() => true, () => false);
  if (!exists) { if (!cfg.createBucket) throw new Error(`bucket ${Bucket} does not exist or is not accessible (enable "create bucket" to create it)`); await s3.send(new CreateBucketCommand({ Bucket, ...(creds.region !== 'us-east-1' ? { CreateBucketConfiguration: { LocationConstraint: creds.region } } : {}) })); log(`Created bucket ${Bucket}`); }
  log(`Uploading ${files.length} files to s3://${Bucket}/${pre}…`);
  for (const f of files) await s3.send(new PutObjectCommand({ Bucket, Key: pre + f.path, Body: f.data, ContentType: mimeOf(f.path), CacheControl: f.path.endsWith('.html') ? 'no-cache' : 'public, max-age=31536000, immutable' }));
  if (cfg.pruneStale) { const keep = new Set(files.map(f => pre + f.path)); const l = await s3.send(new ListObjectsV2Command({ Bucket, Prefix: pre })); const stale = (l.Contents ?? []).map((o: any) => o.Key).filter((k: string) => !keep.has(k));
    if (stale.length) { await s3.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: stale.map((Key: string) => ({ Key })) } })); log(`Pruned ${stale.length} stale objects`); } }
  if (!pre) await s3.send(new PutBucketWebsiteCommand({ Bucket, WebsiteConfiguration: { IndexDocument: { Suffix: 'index.html' }, ...(files.some(f => f.path === '404.html') ? { ErrorDocument: { Key: '404.html' } } : {}) } }));
  if (cfg.distributionId) { await factory.cloudfront(creds).send(new CreateInvalidationCommand({ DistributionId: cfg.distributionId, InvalidationBatch: { CallerReference: String(Date.now()), Paths: { Quantity: 1, Items: [`/${pre}*`] } } })); log('CloudFront invalidation requested'); }
  return { url: cfg.publicUrl ?? `http://${Bucket}.s3-website${LEGACY_DASH.has(creds.region) ? '-' : '.'}${creds.region}.amazonaws.com/${pre}` };
};

// ---------------------------------------------------------------- Google Cloud Storage (service account)
export async function gcpToken(sa: { client_email: string; private_key: string }, fetchImpl: typeof fetch) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url'); const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/devstorage.read_write', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })}`;
  const sig = createSign('RSA-SHA256').update(unsigned).sign(sa.private_key).toString('base64url');
  const r = await json(await fetchImpl('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }) }), 'GCP token exchange');
  return r.access_token as string;
}
export const gcp: Target = async ({ files, creds, cfg, log, fetch }) => {
  if (!cfg.bucket) throw new Error('set a bucket in the deploy settings'); const sa = JSON.parse(creds.serviceAccountJson); const token = await gcpToken(sa, fetch); const H = { authorization: `Bearer ${token}` };
  const pre = cfg.prefix ? cfg.prefix.replace(/\/?$/, '/') : ''; log(`Uploading ${files.length} files to gs://${cfg.bucket}/${pre}…`);
  for (const f of files) await json(await fetch(`https://storage.googleapis.com/upload/storage/v1/b/${cfg.bucket}/o?uploadType=media&name=${encodeURIComponent(pre + f.path)}`, { method: 'POST', headers: { ...H, 'content-type': mimeOf(f.path) }, body: new Uint8Array(f.data) }), `upload ${f.path}`);
  if (!pre) { const r = await fetch(`https://storage.googleapis.com/storage/v1/b/${cfg.bucket}`, { method: 'PATCH', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ website: { mainPageSuffix: 'index.html', notFoundPage: '404.html' } }) }); if (!r.ok) log(`warning: could not set website config (HTTP ${r.status})`); }
  return { url: cfg.publicUrl ?? `https://storage.googleapis.com/${cfg.bucket}/${pre}index.html` };
};

export const TARGETS: Record<DeployConfig['target'], Target> = { vercel, netlify, aws, gcp };

/** Self-hosting bundle: project files + Dockerfile/compose/README (never overwrites files the project already has). */
export function bundleExtras(files: string[], pkg?: any): Record<string, string> {
  const has = (f: string) => files.includes(f); const out: Record<string, string> = {};
  const node = pkg && (pkg.scripts?.start || pkg.main);
  if (!has('Dockerfile')) out['Dockerfile'] = node
    ? `FROM node:22-alpine\nWORKDIR /app\nCOPY package*.json ./\nRUN npm ci --omit=dev || npm install --omit=dev\nCOPY . .\nENV NODE_ENV=production PORT=3000\nEXPOSE 3000\nUSER node\nCMD ["npm","start"]\n`
    : `FROM nginx:alpine\nCOPY . /usr/share/nginx/html\nEXPOSE 80\n`;
  if (!has('.dockerignore')) out['.dockerignore'] = 'node_modules\n.git\n.env\n*.log\nDEPLOY.md\ndocker-compose.yml\n';
  if (!has('docker-compose.yml')) out['docker-compose.yml'] = `services:\n  app:\n    build: .\n    restart: unless-stopped\n    ports:\n      - "${node ? '3000:3000' : '8080:80'}"\n`;
  out['DEPLOY.md'] = `# Self-hosting\n\n\`\`\`bash\ndocker compose up -d --build\n\`\`\`\n\nThen open http://localhost:${node ? '3000' : '8080'}.\nPut a reverse proxy (Caddy/nginx/Traefik) with TLS in front for production, and set secrets via environment variables — never commit them.\n`;
  return out;
}
