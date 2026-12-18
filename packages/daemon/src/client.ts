import WebSocket from 'ws'; import { runOp, type DaemonPolicy } from './ops.js';

export async function pair(server: string, code: string, name: string, root: string, platform = process.platform): Promise<{ machineId: string; token: string }> {
  const res = await fetch(`${server.replace(/\/$/, '')}/machines/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name, platform, rootDir: root }) });
  const d: any = await res.json().catch(() => ({})); if (!res.ok) throw new Error(d.error ?? `pairing failed (${res.status})`); return d;
}
/** Outbound-only connection (no inbound ports). Reconnects with backoff; stops when the token is revoked (401). */
export function connect(server: string, token: string, policy: DaemonPolicy, log: (m: string) => void = () => {}) {
  let stopped = false, ws: WebSocket | undefined, delay = 1000;
  const url = server.replace(/\/$/, '').replace(/^http/, 'ws') + '/machines/connect';
  const open = () => {
    if (stopped) return; ws = new WebSocket(url, { headers: { authorization: `Bearer ${token}` } });
    ws.on('open', () => { delay = 1000; log('connected'); });
    ws.on('unexpected-response', (_q, r) => { if (r.statusCode === 401) { log('token revoked or invalid; stopping'); stopped = true; } else log(`server answered ${r.statusCode}`); });
    ws.on('message', async raw => { let m: any; try { m = JSON.parse(String(raw)); } catch { return; } if (!m?.id) return;
      try { const result = await runOp(policy, m.op); ws?.send(JSON.stringify({ id: m.id, ok: true, result })); } catch (e: any) { ws?.send(JSON.stringify({ id: m.id, ok: false, error: e.message })); } });
    ws.on('close', () => { if (stopped) return; log(`disconnected; retrying in ${delay / 1000}s`); setTimeout(open, delay); delay = Math.min(delay * 2, 30_000); });
    ws.on('error', () => { /* close follows */ });
  };
  open(); return { stop() { stopped = true; ws?.close(); } };
}
