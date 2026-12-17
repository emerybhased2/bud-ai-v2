import { ProviderError } from './types.js';
export async function postJson(provider: string, url: string, headers: Record<string, string>, body: unknown, f: typeof fetch = fetch, signal?: AbortSignal) {
  const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  const text = await res.text();
  if (!res.ok) throw new ProviderError(provider, res.status, text);
  return JSON.parse(text);
}
export function safeParse(s: string | undefined): Record<string, unknown> { try { return s ? JSON.parse(s) : {}; } catch { return {}; } }
