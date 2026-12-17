import { openai } from './openai.js';
import { anthropic } from './anthropic.js';
import { gemini } from './gemini.js';
import type { Provider, ProviderId } from './types.js';
export * from './types.js';
export { openai, anthropic, gemini };
export declare const providers: Record<ProviderId, Provider>;
export declare function getProvider(id: string): Provider;
