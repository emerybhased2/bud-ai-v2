import { chromium, type Browser, type Page } from 'playwright-core';
import { startSafeProxy, type IpCheck } from '../safe-net.js';
import { chromiumPath } from '../inspect.js';

export interface BrowserOptions { checkIp?: IpCheck; allowHost?: (h: string) => boolean; timeoutMs?: number; viewport?: { width: number; height: number } }
export interface Snapshot { url: string; title: string; text: string; elements: { id: number; kind: string; label: string; type?: string; href?: string; value?: string; formSensitive?: boolean }[] }

const RISKY = /\b(buy|purchase|pay|checkout|place order|order now|delete|remove account|confirm|transfer|withdraw|subscribe|send|submit|sign ?out|log ?out|unsubscribe)\b/i;

/**
 * A real Chromium session for the AI Worker. All traffic goes through the safe proxy (public internet only), so the page
 * cannot reach internal services even via redirects, DNS rebinding, WebSockets or subresources.
 */
export class BrowserSession {
  private browser?: Browser; private page?: Page; private proxy?: Awaited<ReturnType<typeof startSafeProxy>>; private last?: Snapshot;
  constructor(private o: BrowserOptions = {}) {}
  get blocked() { return this.proxy?.blocked ?? []; }

  private async ensure() {
    if (this.page) return this.page;
    this.proxy = await startSafeProxy({ checkIp: this.o.checkIp, allowHost: this.o.allowHost });
    this.browser = await chromium.launch({ executablePath: chromiumPath(), headless: true, proxy: { server: `http://127.0.0.1:${this.proxy.port}`, bypass: '<-loopback>' },
      args: [...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), '--disable-dev-shm-usage', '--disable-extensions', '--disable-background-networking'] });
    const ctx = await this.browser.newContext({ viewport: this.o.viewport ?? { width: 1280, height: 800 }, serviceWorkers: 'block', acceptDownloads: false, permissions: [], userAgent: undefined });
    ctx.setDefaultTimeout(this.o.timeoutMs ?? 20_000); this.page = await ctx.newPage();
    this.page.on('dialog', d => { void d.dismiss(); }); // never auto-accept confirm()/prompt() on behalf of the user
    return this.page;
  }

  async open(url: string): Promise<Snapshot> {
    const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw new Error('only http(s) URLs can be opened');
    const page = await this.ensure();
    try { const res = await page.goto(u.toString(), { waitUntil: 'domcontentloaded' }); if (res?.headers()['x-bloom-blocked']) throw new Error(`navigation blocked: ${u.hostname} is not reachable (private/internal or disallowed address)`); } catch (e: any) { throw new Error(/navigation blocked/.test(e.message) ? e.message : this.explain(e)); }
    await page.waitForLoadState('load', { timeout: 8000 }).catch(() => {}); return this.snapshot();
  }
  private explain(e: any) { const m = String(e.message).split('\n')[0]; return /ERR_(TUNNEL|PROXY|CONNECTION)|403/.test(m) && this.blocked.length ? `navigation blocked: ${this.blocked.at(-1)} is not reachable (private/internal or disallowed address)` : m; }

  /** Numbered interactive elements + visible text, so the model can act by index. */
  async snapshot(): Promise<Snapshot> {
    const page = await this.ensure();
    const data = await page.evaluate(() => {
      document.querySelectorAll('[data-bloom-id]').forEach(e => e.removeAttribute('data-bloom-id'));
      const sel = 'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [onclick]'; const out: any[] = []; let id = 1;
      for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
        const r = el.getBoundingClientRect(); const st = getComputedStyle(el); if (r.width === 0 || r.height === 0 || st.visibility === 'hidden' || st.display === 'none') continue;
        el.setAttribute('data-bloom-id', String(id)); const tag = el.tagName.toLowerCase(); const input = el as HTMLInputElement;
        const label = (el.getAttribute('aria-label') || el.innerText || input.placeholder || input.name || input.value || el.getAttribute('title') || '').trim().replace(/\s+/g, ' ').slice(0, 80);
        out.push({ id, kind: tag === 'a' ? 'link' : tag === 'button' || el.getAttribute('role') === 'button' ? 'button' : tag, label, type: input.type || undefined, href: (el as HTMLAnchorElement).href || undefined, formSensitive: !!el.closest('form')?.querySelector('input[type=password], input[autocomplete^=cc-], input[name*=card i]'), value: tag === 'input' && input.type !== 'password' ? input.value || undefined : undefined });
        if (++id > 60) break;
      }
      return { title: document.title, text: (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').slice(0, 3500), elements: out };
    });
    this.last = { url: page.url(), ...data }; return this.last;
  }
  /** Is this action risky enough that it ALWAYS needs approval, whatever the autonomy setting? */
  describeRisk(kind: 'click' | 'type', index: number, text?: string): string | null {
    const el = this.last?.elements.find(e => e.id === index); if (!el) return null;
    if (kind === 'type' && (el.type === 'password' || /card|cvv|cvc|iban|ssn|password/i.test(el.label))) return `typing into a sensitive field ("${el.label}")`;
    if (kind === 'click' && ((el.type === 'submit' && el.formSensitive) || RISKY.test(el.label))) return `clicking "${el.label}" (may submit, purchase, send or delete)`;
    void text; return null;
  }
  describeElement(index: number) { const el = this.last?.elements.find(e => e.id === index); return el ? `${el.kind} "${el.label}"${el.href ? ` → ${el.href}` : ''}` : `element ${index}`; }

  private async el(index: number) { const page = await this.ensure(); const loc = page.locator(`[data-bloom-id="${index}"]`); if (!(await loc.count())) throw new Error(`no element ${index}; call browser_snapshot to refresh the element list`); return { page, loc: loc.first() }; }
  async click(index: number) { const { page, loc } = await this.el(index); await loc.click({ timeout: 8000 }); await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(400); return this.snapshot(); }
  async type(index: number, text: string, submit = false) { const { page, loc } = await this.el(index); await loc.fill(text, { timeout: 8000 }); if (submit) { await loc.press('Enter'); await page.waitForLoadState('domcontentloaded', { timeout: 8000 }).catch(() => {}); await page.waitForTimeout(400); } return this.snapshot(); }
  async select(index: number, value: string) { const { loc } = await this.el(index); await loc.selectOption(value); return this.snapshot(); }
  async scroll(dy: number) { const page = await this.ensure(); await page.mouse.wheel(0, Math.max(-5000, Math.min(5000, dy))); await page.waitForTimeout(200); return this.snapshot(); }
  async back() { const page = await this.ensure(); await page.goBack({ timeout: 8000 }).catch(() => {}); return this.snapshot(); }
  async text() { const page = await this.ensure(); return (await page.evaluate(() => document.body?.innerText ?? '')).slice(0, 12_000); }
  async screenshot(): Promise<Buffer> { const page = await this.ensure(); return page.screenshot({ type: 'png' }); }
  async close() { await this.browser?.close().catch(() => {}); await this.proxy?.close().catch(() => {}); this.browser = undefined; this.page = undefined; this.proxy = undefined; }
}

export function renderSnapshot(s: Snapshot): string {
  return [`URL: ${s.url}`, `Title: ${s.title}`, 'Interactive elements:', ...(s.elements.length ? s.elements.map(e => `  [${e.id}] ${e.kind}${e.type && e.type !== 'text' && e.kind === 'input' ? `(${e.type})` : ''} "${e.label}"${e.href ? ` → ${e.href}` : ''}${e.value ? ` = "${e.value}"` : ''}`) : ['  (none)']), 'Page text:', s.text || '(empty)'].join('\n');
}
