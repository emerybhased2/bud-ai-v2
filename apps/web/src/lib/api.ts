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
/** Subscribe to a run's replayable SSE stream (GET). Resolves when the stream ends. */
export async function streamEvents(runId: string, onMsg: (m: SseMsg) => void, signal?: AbortSignal, path = `/runs/${runId}/events`) {
  const res = await fetch(`/api${path}`, { signal, headers: { authorization: `Bearer ${getToken()}` } });
  if (!res.ok || !res.body) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d.error ?? res.statusText); }
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { done, value } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = /^event: (.*)$/m.exec(chunk)?.[1]; const data = /^data: (.*)$/m.exec(chunk)?.[1];
      if (ev && data) { onMsg({ event: ev, data: JSON.parse(data) }); if (ev === 'end') return; }
    }
  }
}
export const MODELS: Record<string, string[]> = {
  anthropic: ['claude-sonnet-4-5', 'claude-opus-4-5', 'claude-haiku-4-5'],
  openai: ['gpt-4.1', 'gpt-4.1-mini', 'o4-mini'],
  gemini: ['gemini-2.5-pro', 'gemini-2.5-flash'],
  // Free OpenCode Zen models (fallback list; refreshed from the live catalogue by loadOpencodeModels)
  opencode: ['big-pickle', 'deepseek-v4.1-flash-free', 'mimo-v2.6-flash-free', 'nemotron-3.5-super-vl-free', 'nemotron-3.5-lightning-free', 'hy4-flash-free', 'iceman-free', 'flint-v1.1-free'],
};
/** Replace the fallback with the currently-free OpenCode Zen models (no-op if the catalogue is unreachable). */
export async function loadOpencodeModels() { try { const m: { id: string }[] = await api('GET', '/catalog/opencode-free'); if (m.length) MODELS.opencode = m.map(x => x.id); } catch { /* keep fallback */ } }
/** Authenticated file download (the API needs a bearer header, so a plain <a href> won't do). */
export async function download(path: string, fallbackName: string) {
  const res = await fetch(`/api${path}`, { headers: { authorization: `Bearer ${getToken()}` } });
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d.error ?? res.statusText); }
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob()); Object.assign(document.createElement('a'), { href: url, download: name }).click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Capture a PNG of the preview in the server-side headless browser and download it. */
export async function screenshot(projectId: string, body: object) {
  const res = await fetch(`/api/projects/${projectId}/screenshot`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${getToken()}` }, body: JSON.stringify(body) });
  if (!res.ok) { const d = await res.json().catch(() => ({})); throw new ApiError(res.status, d.error ?? res.statusText); }
  const url = URL.createObjectURL(await res.blob()); Object.assign(document.createElement('a'), { href: url, download: `preview-${Date.now()}.png` }).click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
