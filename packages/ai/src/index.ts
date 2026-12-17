import { openai } from './openai.js'; import { anthropic } from './anthropic.js'; import { gemini } from './gemini.js';
import type { Provider, ProviderId } from './types.js';
export * from './types.js';
export { openai, anthropic, gemini };
export const providers: Record<ProviderId, Provider> = { openai, anthropic, gemini };
export function getProvider(id: string): Provider { const p = (providers as Record<string, Provider>)[id]; if (!p) throw new Error(`Unknown provider: ${id}`); return p; }
