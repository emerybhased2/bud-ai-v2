import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import { inspectPage, renderReport, chromiumPath } from './inspect.js';

const files: Record<string, string> = {};
const read = async (p: string) => files[p] ?? null;
const hits: string[] = []; const canary = http.createServer((req, res) => { hits.push(req.url ?? ''); res.setHeader('access-control-allow-origin', '*'); res.end('secret'); });
await new Promise<void>(r => canary.listen(0, '127.0.0.1', r)); const cport = (canary.address() as any).port;
afterAll(() => { canary.close(); });
const png = (b?: Buffer) => b && b.subarray(1, 4).toString() === 'PNG';

describe.skipIf(!chromiumPath())('inspectPage (headless Chromium)', () => {
  it('reports title, text, console/page errors, failed requests and broken images; returns a PNG', async () => {
    files['index.html'] = '<!doctype html><title>Shop</title><link rel=stylesheet href=missing.css><body><h1>Hello inspector</h1><img src=nope.png><script src=app.js></script></body>';
    files['app.js'] = 'console.error("boom-console"); setTimeout(()=>{ throw new Error("boom-uncaught") },10);';
    const r = await inspectPage({ mode: 'static', readFile: read, screenshot: true });
    expect(r.status).toBe(200); expect(r.title).toBe('Shop'); expect(r.text).toContain('Hello inspector');
    expect(r.consoleErrors.join()).toContain('boom-console'); expect(r.pageErrors.join()).toContain('boom-uncaught');
    expect(r.failedRequests.join()).toMatch(/404 GET \/missing\.css/); expect(r.stats.brokenImages).toBe(1); expect(png(r.screenshot)).toBe(true);
    const txt = renderReport(r); expect(txt).toContain('Uncaught JS errors'); expect(txt).toContain('Hello inspector');
  }, 60000);
  it('reports a blank page and horizontal overflow', async () => {
    files['index.html'] = '<body><div style="width:3000px;height:10px"></div></body>';
    const r = await inspectPage({ mode: 'static', readFile: read, viewport: { width: 390, height: 800 } }); expect(r.text.trim()).toBe(''); expect(r.stats.horizontalOverflow).toBe(true); expect(renderReport(r)).toContain('overflow: YES');
  }, 60000);
  it('SECURITY: project JS cannot reach loopback services, other hosts or WebSockets', async () => {
    files['index.html'] = `<body><h1>x</h1><script>
      fetch('http://127.0.0.1:${cport}/fetch').catch(()=>{}); new Image().src='http://127.0.0.1:${cport}/img'; try{ new WebSocket('ws://127.0.0.1:${cport}/ws') }catch(e){}
      fetch('http://example.com/').catch(()=>{}); var s=document.createElement('script'); s.src='http://localhost:${cport}/script'; document.body.appendChild(s);</script></body>`;
    const r = await inspectPage({ mode: 'static', readFile: read }); await new Promise(r => setTimeout(r, 300));
    expect(hits).toEqual([]); expect(r.blockedRequests.length).toBeGreaterThanOrEqual(3); expect(r.blockedRequests.join()).toContain('example.com');
  }, 60000);
  it('rejects path traversal and 404s missing files; entry can be another page', async () => {
    files['about.html'] = '<title>About</title><p>about me</p>'; const r = await inspectPage({ mode: 'static', readFile: read, entry: 'about.html' }); expect(r.title).toBe('About');
    const bad = await inspectPage({ mode: 'static', readFile: read, entry: '../../etc/passwd' }); expect(bad.title).not.toContain('root');
    const gone = await inspectPage({ mode: 'static', readFile: read, entry: 'nothing.html' }); expect(gone.status).toBe(404);
  }, 90000);
  it('live mode browses only the given address (loopback test server)', async () => {
    const srv = http.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end(q.url === '/' ? '<title>Live</title><h1>live ok</h1><script>fetch("http://127.0.0.1:' + cport + '/x").catch(()=>{})</script>' : 'x'); });
    await new Promise<void>(r => srv.listen(0, '127.0.0.1', r)); const port = (srv.address() as any).port;
    // Chromium never proxies loopback unless <-loopback> is set, which we do; so use the machine's non-loopback address like a container IP.
    const { networkInterfaces } = await import('node:os'); const ip = Object.values(networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address;
    srv.close(); if (!ip) return;
    const s2 = http.createServer((q, s) => { s.setHeader('content-type', 'text/html'); s.end('<title>Live</title><h1>live ok</h1><script>fetch("http://127.0.0.1:' + cport + '/x").catch(()=>{})</script>'); }); await new Promise<void>(r => s2.listen(0, ip, r));
    try { const r = await inspectPage({ mode: 'live', ip, port: (s2.address() as any).port }); expect(r.title).toBe('Live'); expect(r.text).toContain('live ok'); expect(hits).toEqual([]); } finally { s2.close(); }
  }, 60000);
});
