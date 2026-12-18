import { existsSync } from 'node:fs';
import { chromium, type Browser } from 'playwright-core';

/**
 * Visual inspection of a project's preview in a real headless Chromium.
 *
 * SECURITY: the page runs untrusted project JavaScript inside a browser on the API host, so network access is
 * deliberately closed on three layers: (1) a Playwright route handler fulfils the synthetic static origin from
 * project files and aborts everything else (only the sandbox container's address:port is allowed in live mode);
 * (2) WebSockets are closed; (3) Chromium is pointed at an unroutable proxy so anything that bypasses interception
 * (and loopback, via `<-loopback>`) fails to connect. Service workers/downloads/permissions are off, and every
 * inspection uses a fresh incognito context in a fresh browser that is closed afterwards.
 */
export interface InspectOptions {
  /** static: serve files via `readFile`; live: browse http://<ip>:<port> */
  mode: 'static' | 'live';
  readFile?: (relPath: string) => Promise<string | null>;
  entry?: string; ip?: string; port?: number; urlPath?: string;
  viewport?: { width: number; height: number }; screenshot?: boolean; fullPage?: boolean; timeoutMs?: number;
}
export interface InspectReport {
  url: string; status: number | null; title: string; consoleErrors: string[]; pageErrors: string[]; failedRequests: string[]; blockedRequests: string[];
  text: string; stats: { elements: number; brokenImages: number; horizontalOverflow: boolean }; screenshot?: Buffer; timedOut: boolean;
}

const STATIC_ORIGIN = 'http://bloom-preview.invalid';
const MIME: Record<string, string> = { html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8', json: 'application/json', svg: 'image/svg+xml', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8', ico: 'image/x-icon' };
const mimeOf = (p: string) => MIME[p.split('.').pop()?.toLowerCase() ?? ''] ?? 'application/octet-stream';
const safeRel = (p: string) => { const r = decodeURIComponent(p).replace(/^\/+/, '').replace(/[?#].*$/, ''); return r.split('/').some(s => s === '..') ? null : r; };

export function chromiumPath(): string | undefined {
  const c = process.env.BLOOM_CHROMIUM ?? '/opt/pw-browsers/chromium'; return existsSync(c) ? c : undefined;
}

let active = 0; const waiters: (() => void)[] = []; const MAX = Number(process.env.INSPECT_CONCURRENCY ?? 2);
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX) await new Promise<void>(r => waiters.push(r)); active++;
  try { return await fn(); } finally { active--; waiters.shift()?.(); }
}

export const inspectPage = (o: InspectOptions) => slot(() => run(o));

async function run(o: InspectOptions): Promise<InspectReport> {
  const timeout = Math.min(o.timeoutMs ?? 20_000, 60_000);
  if (o.mode === 'live' && (!o.ip || !o.port)) throw new Error('live inspection needs a container address and port');
  const base = o.mode === 'live' ? `http://${o.ip}:${o.port}` : STATIC_ORIGIN;
  const entry = o.mode === 'static' ? (safeRel(o.entry ?? 'index.html') ?? 'index.html') : undefined;
  const startUrl = o.mode === 'static' ? `${STATIC_ORIGIN}/${entry}` : `${base}${o.urlPath?.startsWith('/') ? o.urlPath : '/'}`;
  const bypass = o.mode === 'live' ? `<-loopback>;${o.ip}` : '<-loopback>';
  const browser: Browser = await chromium.launch({ executablePath: chromiumPath(), headless: true, proxy: { server: 'http://127.0.0.1:1', bypass },
    args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), '--disable-dev-shm-usage', '--disable-extensions', '--disable-background-networking'] });
  const rep: InspectReport = { url: startUrl, status: null, title: '', consoleErrors: [], pageErrors: [], failedRequests: [], blockedRequests: [], text: '', stats: { elements: 0, brokenImages: 0, horizontalOverflow: false }, timedOut: false };
  const cap = (arr: string[], s: string) => { if (arr.length < 20) arr.push(s.slice(0, 300)); };
  try {
    const ctx = await browser.newContext({ viewport: o.viewport ?? { width: 1280, height: 800 }, serviceWorkers: 'block', acceptDownloads: false, permissions: [], javaScriptEnabled: true, deviceScaleFactor: 1 });
    ctx.setDefaultTimeout(timeout); await ctx.routeWebSocket(/.*/, ws => { void ws.close(); });
    await ctx.route('**/*', async route => {
      const req = route.request(); const u = new URL(req.url());
      if (u.origin === STATIC_ORIGIN && o.mode === 'static') {
        const rel = safeRel(u.pathname === '/' ? '/index.html' : u.pathname); const body = rel == null ? null : await o.readFile!(rel).catch(() => null);
        if (body == null) return route.fulfill({ status: 404, contentType: 'text/plain', body: 'not found' });
        return route.fulfill({ status: 200, contentType: mimeOf(rel!), body });
      }
      if (o.mode === 'live' && u.origin === base) return route.continue();
      if (u.protocol === 'data:' || u.protocol === 'blob:' || u.protocol === 'about:') return route.continue();
      cap(rep.blockedRequests, `${req.method()} ${req.url()}`); return route.abort('blockedbyclient');
    });
    const page = await ctx.newPage();
    page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') cap(rep.consoleErrors, `[${m.type()}] ${m.text()}`); });
    page.on('pageerror', e => cap(rep.pageErrors, e.message));
    page.on('response', r => { if (r.status() >= 400) cap(rep.failedRequests, `${r.status()} ${r.request().method()} ${r.url().replace(STATIC_ORIGIN, '')}`); });
    page.on('requestfailed', r => { const f = r.failure()?.errorText ?? ''; if (!/blockedbyclient/i.test(f)) cap(rep.failedRequests, `${f} ${r.url().replace(STATIC_ORIGIN, '')}`); });
    try {
      const res = await page.goto(startUrl, { waitUntil: 'load', timeout }); rep.status = res?.status() ?? null;
      await page.waitForLoadState('networkidle', { timeout: Math.min(3000, timeout) }).catch(() => {}); await page.waitForTimeout(300);
    } catch (e: any) { rep.timedOut = /timeout/i.test(e.message); cap(rep.pageErrors, `navigation: ${String(e.message).split('\n')[0]}`); }
    rep.title = await page.title().catch(() => '');
    const info = await page.evaluate(() => ({ text: document.body?.innerText ?? '', elements: document.querySelectorAll('*').length,
      brokenImages: [...document.images].filter(i => i.complete && i.naturalWidth === 0).length, horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1 })).catch(() => null);
    if (info) { rep.text = info.text.replace(/\n{3,}/g, '\n\n').slice(0, 4000); rep.stats = { elements: info.elements, brokenImages: info.brokenImages, horizontalOverflow: info.horizontalOverflow }; }
    if (o.screenshot) rep.screenshot = await page.screenshot({ type: 'png', fullPage: !!o.fullPage }).catch(() => undefined);
    return rep;
  } finally { await browser.close().catch(() => {}); }
}

/** Compact, text-only rendering for the agent (providers in @bloom/ai are text-only for tool results). */
export function renderReport(r: InspectReport): string {
  const L = [`URL: ${r.url}`, `HTTP status: ${r.status ?? 'none (navigation failed)'}${r.timedOut ? ' (timed out)' : ''}`, `Title: ${r.title || '(none)'}`,
    `DOM: ${r.stats.elements} elements, ${r.stats.brokenImages} broken image(s), horizontal overflow: ${r.stats.horizontalOverflow ? 'YES' : 'no'}`];
  const sec = (h: string, a: string[]) => { if (a.length) L.push(`${h} (${a.length}):`, ...a.map(x => `  - ${x}`)); };
  sec('Uncaught JS errors', r.pageErrors); sec('Console errors/warnings', r.consoleErrors); sec('Failed requests', r.failedRequests);
  sec('Blocked external requests (network is closed for inspection)', r.blockedRequests);
  L.push('Visible text:', r.text.trim() ? r.text.slice(0, 2000) : '(page is blank)');
  return L.join('\n');
}
