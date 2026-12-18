import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import { BrowserSession, renderSnapshot } from './browser.js';
import { chromiumPath } from '../inspect.js';

const secrets: string[] = []; const internal = http.createServer((q, s) => { secrets.push(q.url ?? ''); s.end('internal'); });
await new Promise<void>(r => internal.listen(0, '127.0.0.2', r)); const iport = (internal.address() as any).port;
let submitted = '';
const site = http.createServer((q, s) => {
  s.setHeader('content-type', 'text/html');
  if (q.url?.startsWith('/search')) { const u = new URL(q.url, 'http://x'); return s.end(`<title>Results</title><h1>Results for ${u.searchParams.get('q')}</h1><a href="/item">First item</a>`); }
  if (q.url === '/item') return s.end('<title>Item</title><p>The item page</p>');
  if (q.url === '/buy') { submitted = 'bought'; return s.end('<title>Done</title>bought'); }
  s.end(`<title>Shop</title><h1>Welcome</h1><form action="/search"><input name="q" placeholder="Search"><button>Go</button></form><a href="/item">Item</a><button onclick="location='/buy'">Buy now</button><input type="password" name="pw" placeholder="Password"><script>fetch('http://127.0.0.2:${iport}/from-page').catch(()=>{})</script>`);
});
await new Promise<void>(r => site.listen(0, '127.0.0.1', r)); const sport = (site.address() as any).port;
// allow ONLY the shop's own port on loopback (test hook); everything else stays blocked by the real default
const allowShop = (ip: string) => ip !== '127.0.0.1'; // checkIp returns true when BLOCKED // 127.0.0.1 = the shop; 127.0.0.2 = the 'internal service' that must stay unreachable
let b: BrowserSession; afterAll(async () => { await b?.close(); site.close(); internal.close(); });

describe.skipIf(!chromiumPath())('BrowserSession', () => {
  it('opens, snapshots, types, submits, follows links; risky actions are flagged; internal fetches from the page are blocked', async () => {
    b = new BrowserSession({ checkIp: allowShop, allowHost: h => true });
    const s = await b.open(`http://127.0.0.1:${sport}/`); expect(s.title).toBe('Shop'); expect(renderSnapshot(s)).toContain('Welcome');
    const search = s.elements.find(e => e.label === 'Search')!; const buy = s.elements.find(e => /Buy now/.test(e.label))!; const pw = s.elements.find(e => e.type === 'password')!; const go = s.elements.find(e => e.label === 'Go')!;
    expect(b.describeRisk('click', buy.id)).toContain('Buy now'); expect(b.describeRisk('type', pw.id)).toContain('sensitive'); expect(b.describeRisk('click', go.id)).toBeNull(); // a plain search submit is not risky by itself
    const typed = await b.type(search.id, 'red shoes', true); expect(typed.title).toBe('Results'); expect(typed.text).toContain('red shoes');
    const item = typed.elements.find(e => e.label === 'First item')!; const next = await b.click(item.id); expect(next.title).toBe('Item'); expect(next.text).toContain('The item page');
    expect((await b.back()).title).toBe('Results'); expect(submitted).toBe(''); expect(secrets).toEqual([]); expect(await b.text()).toContain('Results');
    expect((await b.screenshot()).subarray(1, 4).toString()).toBe('PNG'); await expect(b.click(999)).rejects.toThrow(/no element/);
  }, 90000);
  it('default policy blocks loopback navigation entirely', async () => {
    const strict = new BrowserSession(); try { await expect(strict.open(`http://127.0.0.2:${iport}/`)).rejects.toThrow(/blocked|ERR_/); await expect(strict.open('http://localhost/')).rejects.toThrow(); await expect(strict.open('file:///etc/passwd')).rejects.toThrow(/http/); expect(secrets).toEqual([]); } finally { await strict.close(); }
  }, 60000);
});
