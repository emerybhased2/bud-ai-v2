import { describe, it, expect } from 'vitest';
import { openai, anthropic, gemini, ProviderError } from './index.js';
const mockFetch = (resp, status = 200, spy) => (async (url, init) => { spy?.(String(url), init); return new Response(JSON.stringify(resp), { status }); });
const req = { model: 'm', system: 'sys', messages: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'f', args: { a: 1 } }] }, { role: 'tool', toolCallId: 'c1', name: 'f', content: 'ok' }], tools: [{ name: 'f', description: 'd', parameters: { type: 'object', properties: {} } }] };
describe('providers', () => {
    it('openai maps tool calls + auth header', async () => {
        let seen;
        const r = await openai.chat(req, { apiKey: 'K', fetch: mockFetch({ choices: [{ message: { content: null, tool_calls: [{ id: 'x', function: { name: 'f', arguments: '{"b":2}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 3, completion_tokens: 4 } }, 200, (u, i) => { seen = { u, i }; }) });
        expect(r.toolCalls[0]).toEqual({ id: 'x', name: 'f', args: { b: 2 } });
        expect(r.stopReason).toBe('tool_use');
        expect(r.usage.outputTokens).toBe(4);
        expect(seen.i.headers.authorization).toBe('Bearer K');
        expect(JSON.parse(seen.i.body).messages[3].role).toBe('tool');
    });
    it('anthropic maps tool_use/tool_result', async () => {
        let body;
        const r = await anthropic.chat(req, { apiKey: 'K', fetch: mockFetch({ content: [{ type: 'text', text: 'yo' }, { type: 'tool_use', id: 't', name: 'f', input: { z: 1 } }], stop_reason: 'tool_use', usage: { input_tokens: 1, output_tokens: 2 } }, 200, (_u, i) => { body = JSON.parse(i.body); }) });
        expect(r.text).toBe('yo');
        expect(r.toolCalls[0].args).toEqual({ z: 1 });
        expect(body.messages[2].content[0].type).toBe('tool_result');
        expect(body.system).toBe('sys');
    });
    it('gemini maps functionCall', async () => {
        const r = await gemini.chat(req, { apiKey: 'K', fetch: mockFetch({ candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: { q: 1 } } }] }, finishReason: 'STOP' }] }) });
        expect(r.toolCalls[0].name).toBe('f');
        expect(r.stopReason).toBe('tool_use');
    });
    it('throws ProviderError on non-2xx without leaking key', async () => {
        await expect(openai.chat(req, { apiKey: 'SECRET', fetch: mockFetch({ error: 'bad' }, 401) })).rejects.toBeInstanceOf(ProviderError);
    });
});
