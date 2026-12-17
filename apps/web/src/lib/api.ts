export const getToken = () => (typeof window === 'undefined' ? null : localStorage.getItem('bloom_token'));
export const setToken = (t: string | null) => (t ? localStorage.setItem('bloom_token', t) : localStorage.removeItem('bloom_token'));

export class ApiError extends Error { constructor(public status: number, msg: string) { super(msg); } }
export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const t = getToken();
  const res = await fetch(`/api${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); const data = text ? JSON.parse(text) : null;
  if (!res.ok) { if (res.status === 401 && typeof window !== 'undefined' && !path.startsWith('/auth/')) { setToken(null); window.location.href = '/login'; } throw new ApiError(res.status, data?.error ?? res.statusText); }
  return data as T;
}

export interface SseMsg { event: string; data: any }
/** POST and parse a text/event-stream response incrementally. */
export async function streamRun(path: string, body: unknown, onMsg: (m: SseMsg) => void, signal?: AbortSignal) {
  const res = await fetch(`/api${path}`, { method: 'POST', signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${getToken()}` }, body: JSON.stringify(body) });
  if (!res.ok || !res.body) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d.error ?? res.statusText); }
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (.*)$/m.exec(chunk)?.[1]; const data = /^data: (.*)$/m.exec(chunk)?.[1];
      if (ev && data) onMsg({ event: ev, data: JSON.parse(data) });
    }
  }
}
export const MODELS: Record<string, string[]> = {
  anthropic: ['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5'],
  openai: ['gpt-4.1', 'gpt-4.1-mini', 'o4-mini'],
  gemini: ['gemini-2.5-pro', 'gemini-2.5-flash'],
};
