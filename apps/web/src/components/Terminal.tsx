'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import '@xterm/xterm/css/xterm.css';

const WS_BASE = process.env.NEXT_PUBLIC_API_WS ?? 'ws://localhost:4000';

/** Interactive shell in the project's sandbox container (xterm.js <-> WebSocket <-> PTY <-> docker exec). */
export default function Terminal({ projectId, onFilesChanged }: { projectId: string; onFilesChanged?: () => void }) {
  const host = useRef<HTMLDivElement>(null); const [status, setStatus] = useState<'connecting' | 'open' | 'closed'>('connecting'); const [nonce, setNonce] = useState(0); const retries = useRef(0);
  useEffect(() => {
    let disposed = false; let ws: WebSocket | undefined; let cleanup = () => {};
    (async () => {
      const [{ Terminal: XTerm }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (disposed || !host.current) return;
      const term = new XTerm({ fontSize: 13, cursorBlink: true, theme: { background: '#0b0c10' }, convertEol: true }); const fit = new FitAddon();
      term.loadAddon(fit); term.open(host.current); fit.fit();
      try {
        const { ticket } = await api('POST', `/projects/${projectId}/terminal-ticket`);
        ws = new WebSocket(`${WS_BASE}/terminal?ticket=${ticket}`);
        ws.onopen = () => { setStatus('open'); retries.current = 0; ws!.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows })); term.focus(); };
        ws.onmessage = e => term.write(typeof e.data === 'string' ? e.data : new Uint8Array(e.data));
        ws.onclose = ev => { setStatus('closed'); onFilesChanged?.(); // the server keeps the shell alive for 2 minutes: reconnect automatically and the scrollback is replayed
          if (!disposed && ev.code !== 4000 && ev.code !== 4401 && retries.current < 5) { retries.current++; term.write('\r\n\x1b[90m[connection lost, reattaching…]\x1b[0m\r\n'); setTimeout(() => !disposed && setNonce(n => n + 1), 1500 * retries.current); } else term.write('\r\n\x1b[90m[disconnected]\x1b[0m\r\n'); };
        term.onData(d => ws?.readyState === 1 && ws.send(JSON.stringify({ t: 'i', d })));
        const ro = new ResizeObserver(() => { try { fit.fit(); if (ws?.readyState === 1) ws.send(JSON.stringify({ t: 'r', c: term.cols, r: term.rows })); } catch { /* hidden */ } });
        ro.observe(host.current);
        cleanup = () => { ro.disconnect(); term.dispose(); };
      } catch (e: any) { term.write(`\x1b[31m${e.message}\x1b[0m\r\n`); setStatus('closed'); cleanup = () => term.dispose(); }
    })();
    return () => { disposed = true; ws?.close(); cleanup(); };
  }, [projectId, nonce, onFilesChanged]);
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-[var(--line)] px-3 py-1 text-xs text-[var(--muted)]">
        <span>Terminal · {status}</span>{status === 'closed' && <button className="btn-ghost !py-0" onClick={() => setNonce(n => n + 1)}>Reconnect</button>}</div>
      <div ref={host} className="min-h-0 flex-1 p-1" data-testid="terminal" />
    </div>
  );
}
