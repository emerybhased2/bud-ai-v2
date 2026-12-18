import type { SandboxDriver } from '@bloom/sandbox';

export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skip';
export interface Check { id: string; name: string; status: CheckStatus; detail?: string }
export interface ValidationReport { ok: boolean; checks: Check[]; summary: string }
export interface ValidateOptions { /** run `npm install` first when dependencies are declared (needs network egress) */ install?: boolean; timeoutMs?: number; signal?: AbortSignal }

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param']);
/** Very small HTML sanity check: balanced non-void tags and the basics. Not a full parser. */
export function checkHtml(src: string): string[] {
  const problems: string[] = []; const stripped = src.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, m => m.replace(/>[\s\S]*</, '><'));
  const stack: string[] = []; const re = /<\/?([a-zA-Z][\w-]*)\b[^>]*?(\/?)>/g; let m: RegExpExecArray | null;
  while ((m = re.exec(stripped))) {
    const tag = m[1].toLowerCase(); const closing = m[0].startsWith('</'); if (VOID.has(tag) || m[2] === '/') continue;
    if (!closing) stack.push(tag); else { const i = stack.lastIndexOf(tag); if (i < 0) problems.push(`stray </${tag}>`); else { for (const open of stack.splice(i).slice(1)) if (!['p', 'li', 'td', 'th', 'tr', 'dd', 'dt', 'option', 'body', 'html', 'head'].includes(open)) problems.push(`<${open}> is not closed`); } }
  }
  for (const open of stack) if (!['p', 'li', 'td', 'th', 'tr', 'dd', 'dt', 'option', 'body', 'html', 'head'].includes(open)) problems.push(`<${open}> is not closed`);
  if (/<html\b/i.test(src)) { if (!/<title>[^<]+<\/title>/i.test(src)) problems.push('missing <title>'); if (!/<meta[^>]+viewport/i.test(src)) problems.push('missing viewport meta (not mobile friendly)'); if (!/<html[^>]+lang=/i.test(src)) problems.push('missing lang on <html>'); }
  return [...new Set(problems)].slice(0, 8);
}
const SECRET_RES: [RegExp, string][] = [[/-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/, 'private key'], [/\bsk_live_[A-Za-z0-9]{16,}/, 'Stripe live secret key'], [/\bAKIA[0-9A-Z]{16}\b/, 'AWS access key id'], [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'], [/\bsk-ant-[A-Za-z0-9_-]{20,}/, 'Anthropic API key'], [/\bsk-(?:proj-)?[A-Za-z0-9]{32,}/, 'OpenAI-style API key']];

const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const tail = (s: string, n = 600) => (s.length > n ? '…' + s.slice(-n) : s).trim();

/** Static + dynamic validation of the project in `sb`. Never throws for project problems, only reports them. */
export async function validateProject(sb: SandboxDriver, opts: ValidateOptions = {}): Promise<ValidationReport> {
  const checks: Check[] = []; const add = (id: string, name: string, status: CheckStatus, detail?: string) => checks.push({ id, name, status, detail });
  const files = await sb.listFiles('.'); const has = (f: string) => files.includes(f);
  if (files.length === 0) { return { ok: false, checks: [{ id: 'files', name: 'Project has files', status: 'fail', detail: 'the project is empty' }], summary: 'FAILED: the project is empty' }; }
  const read = async (f: string) => { try { return await sb.readFile(f); } catch { return null; } };
  const timeout = opts.timeoutMs ?? 120_000;

  // JSON validity
  const bad: string[] = []; for (const f of files.filter(f => f.endsWith('.json') && !f.includes('node_modules')).slice(0, 100)) { const c = await read(f); if (c == null) continue; try { JSON.parse(c); } catch (e: any) { bad.push(`${f}: ${e.message}`); } }
  add('json', 'JSON files parse', bad.length ? 'fail' : 'pass', bad.slice(0, 5).join('\n') || undefined);

  // JS syntax (node --check)
  const js = files.filter(f => /\.(m?js|cjs)$/.test(f)).slice(0, 300);
  if (js.length) { const r = await sb.exec(`fail=0; for f in ${js.map(q).join(' ')}; do node --check "$f" 2>&1 || { echo "^ in $f"; fail=1; }; done; exit $fail`, { timeoutMs: 60_000, signal: opts.signal }); add('js-syntax', `JavaScript syntax (${js.length} files)`, r.exitCode === 0 ? 'pass' : 'fail', r.exitCode === 0 ? undefined : tail(r.stdout + r.stderr)); }

  // HTML sanity
  const html = files.filter(f => /\.html?$/.test(f)).slice(0, 50); const hp: string[] = [];
  for (const f of html) { const c = await read(f); if (c) for (const p of checkHtml(c)) hp.push(`${f}: ${p}`); }
  if (html.length) add('html', `HTML structure (${html.length} files)`, hp.length ? 'warn' : 'pass', hp.slice(0, 8).join('\n') || undefined);

  // Local references from HTML exist
  const missing: string[] = [];
  for (const f of html) { const c = await read(f); if (!c) continue; const dir = f.includes('/') ? f.slice(0, f.lastIndexOf('/') + 1) : ''; for (const m of c.matchAll(/(?:src|href)=["']([^"'#?:]+)["']/g)) { const ref = m[1]; if (ref.startsWith('/') || ref.startsWith('//') || ref.startsWith('data:')) continue; const full = (dir + ref).replace(/\/\.\//g, '/'); if (!has(full) && !has(ref)) missing.push(`${f} → ${ref}`); } }
  if (html.length) add('refs', 'Local asset references resolve', missing.length ? 'fail' : 'pass', [...new Set(missing)].slice(0, 8).join('\n') || undefined);

  // Secrets
  const hits: string[] = []; for (const f of files.filter(f => !/\.(png|jpe?g|gif|ico|woff2?|lock)$/.test(f) && !/\.env\.example$/.test(f) && !f.includes('node_modules')).slice(0, 400)) { const c = await read(f); if (!c) continue; for (const [re, label] of SECRET_RES) if (re.test(c)) hits.push(`${f}: ${label}`); }
  add('secrets', 'No hard-coded secrets', hits.length ? 'fail' : 'pass', hits.slice(0, 8).join('\n') || undefined);
  const envFiles = files.filter(f => /(^|\/)\.env(\.(?!example|sample)[\w.-]+)?$/.test(f)); if (envFiles.length) add('env-committed', '.env files stay out of version control', 'warn', `${envFiles.join(', ')} — add to .gitignore; use .env.example`);

  // Manifest / schema specifics
  if (has('manifest.json')) { try { const m = JSON.parse((await read('manifest.json'))!); const miss = ['manifest_version', 'name', 'version'].filter(k => !(k in m)); add('chrome-manifest', 'Extension manifest', miss.length ? 'fail' : m.manifest_version === 3 ? 'pass' : 'warn', miss.length ? `missing ${miss.join(', ')}` : m.manifest_version === 3 ? undefined : 'manifest_version should be 3'); } catch { /* reported by json check */ } }
  for (const f of files.filter(f => f.endsWith('schema.prisma'))) { const c = (await read(f)) ?? ''; const miss = ['generator', 'datasource', 'model'].filter(k => !new RegExp(`^${k}\\b`, 'm').test(c)); add('prisma', `Prisma schema (${f})`, miss.length ? 'fail' : 'pass', miss.length ? `missing ${miss.join(', ')} block` : undefined); }

  // package.json: install / build / test
  const pkgText = await read('package.json');
  if (pkgText) {
    let pkg: any = null; try { pkg = JSON.parse(pkgText); } catch { /* reported above */ }
    if (pkg) {
      const deps = { ...pkg.dependencies, ...pkg.devDependencies }; const needsInstall = Object.keys(deps).length > 0 && !files.some(f => f.startsWith('node_modules/')) ; let installed = !needsInstall;
      if (needsInstall) {
        if (opts.install) { const r = await sb.exec('npm install --no-audit --no-fund 2>&1 | tail -15', { timeoutMs: Math.max(timeout, 180_000), signal: opts.signal }); installed = r.exitCode === 0 && !/npm (error|ERR!)/.test(r.stdout + r.stderr); add('install', 'npm install', installed ? 'pass' : 'fail', installed ? undefined : tail(r.stdout + r.stderr) + '\n(the sandbox may have no network access)'); }
        else add('install', 'Dependencies installed', 'skip', `${Object.keys(deps).length} dependencies not installed; run validate with install=true (needs network)`);
      }
      const script = (n: string) => typeof pkg.scripts?.[n] === 'string' ? pkg.scripts[n] as string : null;
      const build = script('build'), test = script('test'), start = script('start');
      if (build) { if (!installed) add('build', 'npm run build', 'skip', 'dependencies are not installed'); else { const r = await sb.exec('npm run build 2>&1 | tail -40', { timeoutMs: timeout, signal: opts.signal }); add('build', 'npm run build', r.exitCode === 0 ? 'pass' : 'fail', r.exitCode === 0 ? undefined : tail(r.stdout + r.stderr, 1500)); } }
      if (test && !/no test specified/.test(test)) { if (!installed) add('test', 'npm test', 'skip', 'dependencies are not installed'); else { const r = await sb.exec('CI=1 npm test 2>&1 | tail -60', { timeoutMs: timeout, signal: opts.signal }); add('test', 'npm test', r.exitCode === 0 && !/(^|\n)# fail [1-9]/.test(r.stdout) ? 'pass' : 'fail', r.exitCode === 0 && !/(^|\n)# fail [1-9]/.test(r.stdout) ? undefined : tail(r.stdout + r.stderr, 1800)); } }
      else add('test', 'Automated tests', 'warn', 'no test script — add tests so changes can be verified');
      if (!start && !build && !html.length) add('entry', 'Has a way to run', 'warn', 'no "start" or "build" script');
      if (start && pkg.main == null && !files.some(f => /(^|\/)(server|index|app|main)\.m?js$/.test(f)) && !/node |next |vite |tsx /.test(start)) add('start-cmd', 'start script target exists', 'warn', `could not locate what "${start}" runs`);
    }
  } else if (!html.length && !has('manifest.json')) add('entry', 'Has an entry point', 'warn', 'no package.json, index.html or manifest.json');

  const fails = checks.filter(c => c.status === 'fail').length, warns = checks.filter(c => c.status === 'warn').length, skips = checks.filter(c => c.status === 'skip').length;
  return { ok: fails === 0, checks, summary: `${fails === 0 ? 'PASSED' : 'FAILED'}: ${checks.filter(c => c.status === 'pass').length} passed, ${fails} failed, ${warns} warnings, ${skips} skipped` };
}
export function renderValidation(r: ValidationReport): string {
  const icon = { pass: '✓', fail: '✗', warn: '⚠', skip: '–' } as const;
  return [r.summary, ...r.checks.map(c => `${icon[c.status]} ${c.name}${c.detail ? `\n    ${c.detail.replace(/\n/g, '\n    ')}` : ''}`)].join('\n');
}
