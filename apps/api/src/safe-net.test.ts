import { describe, it, expect } from 'vitest';
import http from 'node:http'; import net from 'node:net';
import { isPrivateIp, safeFetchText, startSafeProxy, htmlToText, BlockedAddressError } from './safe-net.js';

describe('isPrivateIp', () => {
  it('blocks internal ranges, allows public', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a00:1', 'not-an-ip']) expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '172.15.0.1', '93.184.216.34', '2606:4700:4700::1111']) expect(isPrivateIp(ip), ip).toBe(false);
  });
});
const hits: string[] = []; const internal = http.createServer((req, res) => { hits.push(req.url ?? ''); res.setHeader('content-type', 'text/html'); res.end('<h1>internal secret</h1>'); });
await new Promise<void>(r => internal.listen(0, '127.0.0.1', r)); const iport = (internal.address() as any).port;
describe('safeFetchText', () => {
  it('refuses loopback / metadata / localhost names / redirects into them — before any connection', async () => {
    await expect(safeFetchText(`http://127.0.0.1:${iport}/a`)).rejects.toThrow(BlockedAddressError);
    await expect(safeFetchText(`http://localhost:${iport}/b`)).rejects.toThrow(/blocked/);
    await expect(safeFetchText('http://169.254.169.254/latest/meta-data/')).rejects.toThrow(/blocked/);
    await expect(safeFetchText('http://[::1]:80/')).rejects.toThrow(/blocked/); await expect(safeFetchText('file:///etc/passwd')).rejects.toThrow(/protocol/);
    expect(hits).toEqual([]);
  });
  it('follows redirects and enforces limits when the target is allowed; each hop is re-checked', async () => {
    const big = http.createServer((q, s) => { if (q.url === '/r') { s.writeHead(302, { location: '/big' }); return s.end(); } if (q.url === '/to-internal') { s.writeHead(302, { location: 'http://127.0.0.1:1/' }); return s.end(); } s.end('x'.repeat(10_000)); });
    await new Promise<void>(r => big.listen(0, '127.0.0.1', r)); const port = (big.address() as any).port; const allow = () => false;
    const ok = await safeFetchText(`http://127.0.0.1:${port}/r`, { checkIp: allow, maxBytes: 1000 }); expect(ok.finalUrl).toContain('/big'); expect(ok.body.length).toBe(1000); expect(ok.truncated).toBe(true);
    await expect(safeFetchText(`http://127.0.0.1:${port}/to-internal`, { checkIp: () => false, timeoutMs: 1500 })).rejects.toThrow(); // hop 2 points at a closed port: errors, never hangs
    await expect(safeFetchText(`http://127.0.0.1:${port}/r`, { checkIp: ip => ip === '127.0.0.1' })).rejects.toThrow(/blocked/); // default-deny applies to every hop
    big.close();
  });
  it('htmlToText', () => { expect(htmlToText('<style>x{}</style><h1>Hi&amp;bye</h1><script>evil()</script><p>a</p><p>b</p>')).toBe('Hi&bye\na\nb'); });
});
describe('safe proxy', () => {
  it('rejects loopback targets for HTTP and CONNECT; passes them when the IP check allows (test hook)', async () => {
    const p = await startSafeProxy(); let via = p.port; const viaProxy = (path: string) => new Promise<number>((res, rej) => { const r = http.request({ host: '127.0.0.1', port: via, path, headers: { host: `127.0.0.1:${iport}` } }, x => { x.resume(); res(x.statusCode!); }); r.on('error', rej); r.end(); });
    expect(await viaProxy(`http://127.0.0.1:${iport}/via-proxy`)).toBe(403);
    const connectStatus = await new Promise<string>(res => { const s = net.connect(p.port, '127.0.0.1', () => s.write(`CONNECT 127.0.0.1:${iport} HTTP/1.1\r\nHost: x\r\n\r\n`)); s.once('data', d => { res(String(d).split('\r\n')[0]); s.destroy(); }); });
    expect(connectStatus).toContain('403'); expect(await viaProxy(`http://localhost:${iport}/n`)).toBeGreaterThanOrEqual(400); expect(hits).toEqual([]); expect(p.blocked.length).toBeGreaterThan(0); await p.close();
    const open = await startSafeProxy({ checkIp: () => false }); via = open.port; expect(await viaProxy(`http://127.0.0.1:${iport}/ok`)).toBe(200); expect(hits).toEqual(['/ok']); await open.close(); hits.length = 0;
    const deny = await startSafeProxy({ checkIp: () => false, allowHost: h => h !== '127.0.0.1' }); via = deny.port; expect(await viaProxy(`http://127.0.0.1:${iport}/no`)).toBe(403); await deny.close();
  });
});
