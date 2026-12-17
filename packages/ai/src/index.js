import { openai } from './openai.js';
import { anthropic } from './anthropic.js';
import { gemini } from './gemini.js';
export * from './types.js';
export { openai, anthropic, gemini };
export const providers = { openai, anthropic, gemini };
export function getProvider(id) { const p = providers[id]; if (!p)
    throw new Error(`Unknown provider: ${id}`); return p; }
