import { ProviderError } from './types.js';
export async function postJson(provider, url, headers, body, f = fetch, signal) {
    const res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
    const text = await res.text();
    if (!res.ok)
        throw new ProviderError(provider, res.status, text);
    return JSON.parse(text);
}
export function safeParse(s) { try {
    return s ? JSON.parse(s) : {};
}
catch {
    return {};
} }
