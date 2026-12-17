import { ProviderError } from './types.js';
export async function postJson(provider: string, url: string, headers: Record<string, string>, body: unknown, f: typeof fetch = fetch, signal?: AbortSignal) {
  const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  const text = await res.text();
  if (!res.ok) throw new ProviderError(provider, res.status, text);
  return JSON.parse(text);
}
export function safeParse(s: string | undefined): Record<string, unknown> { try { return s ? JSON.parse(s) : {}; } catch { return {}; } }

/** POST and iterate server-sent-event `data:` payloads (parsed JSON). Ignores `[DONE]`. */
export async function* postSse(provider: string, url: string, headers: Record<string, string>, body: unknown, f: typeof fetch = fetch, signal?: AbortSignal): AsyncGenerator<any> {
  const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...headers }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new ProviderError(provider, res.status, await res.text());
  if (!res.body) throw new ProviderError(provider, 0, 'empty stream body');
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i: number;
    while ((i = buf.search(/\r?\n\r?\n/)) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i).replace(/^\r?\n\r?\n/, '');
      const data = chunk.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).join('\n');
      if (!data || data === '[DONE]') continue;
      try { yield JSON.parse(data); } catch { /* ignore keep-alives / partial junk */ }
    }
  }
}
