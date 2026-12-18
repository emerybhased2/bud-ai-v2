import { openai } from './openai.js'; import { anthropic } from './anthropic.js'; import { gemini } from './gemini.js';
import type { Provider, ProviderId } from './types.js';
export * from './types.js';
export { openai, anthropic, gemini };
/** OpenCode Zen is OpenAI-compatible (https://opencode.ai/zen/v1); the adapter appends /v1/chat/completions. */
export const OPENCODE_BASE = 'https://opencode.ai/zen';
export const providers: Record<ProviderId, Provider> = { openai, anthropic, gemini, opencode: { ...openai, id: 'opencode' } as Provider };
export function getProvider(id: string): Provider { const p = (providers as Record<string, Provider>)[id]; if (!p) throw new Error(`Unknown provider: ${id}`); return p; }
