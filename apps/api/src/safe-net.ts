import dns from 'node:dns';
import net from 'node:net';
import http from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';

/**
 * Outbound network access for the AI Worker (browser, http_fetch). The worker may only reach the PUBLIC internet:
 * loopback, RFC1918, link-local (incl. cloud metadata 169.254.169.254), CGNAT, multicast and ULA addresses are refused.
 * The check happens on the address actually connected to (custom `lookup`), so DNS rebinding cannot bypass it.
 */
export function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0) || (a === 198 && (b === 18 || b === 19));
  }
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase(); if (l === '::' || l === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l); if (mapped) return isPrivateIp(mapped[1]);
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(l)) { const [h, lo] = l.slice(7).split(':').map(x => parseInt(x, 16)); return isPrivateIp(`${h >> 8}.${h & 255}.${lo >> 8}.${lo & 255}`); }
    return /^f[cd]/.test(l) || /^fe[89ab]/.test(l) || /^ff/.test(l) || l.startsWith('64:ff9b:') || l.startsWith('2001:db8') || l.startsWith('100:');
  }
  return true; // not an IP at all: treat as unsafe
}
export type IpCheck = (ip: string) => boolean;
export class BlockedAddressError extends Error { code = 'EBLOCKED'; constructor(host: string) { super(`access to ${host} is blocked (private or internal address)`); } }

export function makeLookup(blocked: IpCheck = isPrivateIp) {
  return (hostname: string, opts: any, cb: any) => {
    dns.lookup(hostname, { all: true, verbatim: true }, (err, addrs) => {
      if (err) return cb(err);
      const ok = addrs.filter(a => !blocked(a.address)); if (!ok.length || ok.length !== addrs.length) return cb(new BlockedAddressError(hostname));
      if (opts?.all) return cb(null, ok); cb(null, ok[0].address, ok[0].family);
    });
  };
}
export const safeLookup = makeLookup();

export interface FetchResult { status: number; contentType: string; body: string; finalUrl: string; truncated: boolean }
/** GET a public http(s) URL with redirect handling (each hop re-validated), size and time limits. */
export async function safeFetchText(url: string, o: { maxBytes?: number; timeoutMs?: number; signal?: AbortSignal; checkIp?: IpCheck; maxRedirects?: number; headers?: Record<string, string> } = {}): Promise<FetchResult> {
  const lookup = makeLookup(o.checkIp); let cur = url;
  for (let hop = 0; hop <= (o.maxRedirects ?? 5); hop++) {
    const u = new URL(cur); if (!/^https?:$/.test(u.protocol)) throw new Error(`unsupported protocol ${u.protocol}`);
    const host = u.hostname.replace(/^\[|\]$/g, ''); if (net.isIP(host) && (o.checkIp ?? isPrivateIp)(host)) throw new BlockedAddressError(host);
    const res = await new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer; truncated: boolean }>((resolve, reject) => {
      const mod = u.protocol === 'https:' ? https : http; const max = o.maxBytes ?? 500_000;
      const req = mod.request(u, { method: 'GET', lookup: lookup as any, timeout: o.timeoutMs ?? 20_000, headers: { 'user-agent': 'BloomWorker/1.0', accept: 'text/html,text/plain,application/json,*/*;q=0.5', ...o.headers }, signal: o.signal }, r => {
        const chunks: Buffer[] = []; let n = 0, truncated = false;
        r.on('data', (c: Buffer) => { n += c.length; chunks.push(c); if (n > max) { truncated = true; r.destroy(); } });
        r.on('close', () => resolve({ status: r.statusCode ?? 0, headers: r.headers, body: Buffer.concat(chunks).subarray(0, max), truncated }));
        r.on('error', e => (n > 0 ? resolve({ status: r.statusCode ?? 0, headers: r.headers, body: Buffer.concat(chunks), truncated: true }) : reject(e)));
      });
      req.on('timeout', () => req.destroy(new Error('request timed out'))); req.on('error', reject); req.end();
    });
    if (res.status >= 300 && res.status < 400 && res.headers.location) { cur = new URL(res.headers.location, u).toString(); continue; }
    return { status: res.status, contentType: String(res.headers['content-type'] ?? ''), body: res.body.toString('utf8'), finalUrl: cur, truncated: res.truncated };
  }
  throw new Error('too many redirects');
}

/** Strip HTML to readable text for the model (scripts/styles removed). */
export function htmlToText(html: string): string {
  return html.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ').replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Local forward proxy used by the worker's browser: every connection (HTTP and HTTPS via CONNECT, including loopback)
 * is validated at connect time. Chromium is pointed here so nothing can reach internal networks.
 */
export async function startSafeProxy(o: { checkIp?: IpCheck; allowHost?: (host: string) => boolean } = {}) {
  const lookup = makeLookup(o.checkIp); const blocked: string[] = []; const noteBlocked = (h: string) => { if (blocked.length < 50 && !blocked.includes(h)) blocked.push(h); };
  const allowed = (host: string) => { if (o.allowHost && !o.allowHost(host)) return false; if (net.isIP(host) && (o.checkIp ?? isPrivateIp)(host)) return false; return true; };
  const server = http.createServer((req, res) => { // plain-HTTP forward proxying
    let u: URL; try { u = new URL(req.url ?? ''); } catch { res.writeHead(400); return res.end(); }
    const host = u.hostname.replace(/^\[|\]$/g, ''); if (u.protocol !== 'http:' || !allowed(host)) { noteBlocked(host); res.writeHead(403, { 'x-bloom-blocked': '1' }); return res.end('blocked by Bloom network policy'); }
    const up = http.request({ host, port: Number(u.port || 80), method: req.method, path: u.pathname + u.search, headers: Object.fromEntries(Object.entries(req.headers).filter(([k]) => k !== 'proxy-connection')), lookup: lookup as any }, r => { res.writeHead(r.statusCode ?? 502, r.headers); r.pipe(res); });
    up.on('error', e => { if (e instanceof BlockedAddressError || (e as any).code === 'EBLOCKED') noteBlocked(host); if (!res.headersSent) res.writeHead(502); res.end(); }); req.pipe(up);
  });
  server.on('connect', (req, clientSocket: Duplex, head) => { // HTTPS tunnelling
    const [h, p] = String(req.url).split(/:(?=\d+$)/); const host = (h ?? '').replace(/^\[|\]$/g, ''); const port = Number(p || 443);
    const deny = (why = '403 Forbidden') => { noteBlocked(host); clientSocket.end(`HTTP/1.1 ${why}\r\n\r\n`); };
    if (!allowed(host) || port < 1 || port > 65535) return deny();
    const up = net.connect({ host, port, lookup: lookup as any }, () => { clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); if (head?.length) up.write(head); up.pipe(clientSocket); clientSocket.pipe(up); });
    up.on('error', e => { if ((e as any).code === 'EBLOCKED') noteBlocked(host); clientSocket.destroy(); }); clientSocket.on('error', () => up.destroy()); up.setTimeout(60_000, () => up.destroy());
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  return { port: (server.address() as net.AddressInfo).port, blocked, close: () => new Promise<void>(r => { server.closeAllConnections?.(); server.close(() => r()); }) };
}
