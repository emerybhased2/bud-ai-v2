import { describe, it, expect } from 'vitest';
import { openai, anthropic, gemini, type ChatRequest } from './index.js';
const sse = (events: any[]) => (async () => new Response(events.map(e => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } })) as unknown as typeof fetch;
// split body into awkward 7-byte chunks to exercise the incremental parser
const chunked = (events: any[]) => (async () => { const txt = events.map(e => `data: ${typeof e === 'string' ? e : JSON.stringify(e)}\n\n`).join(''); const b = new TextEncoder().encode(txt);
  return new Response(new ReadableStream({ start(c) { for (let i = 0; i < b.length; i += 7) c.enqueue(b.slice(i, i + 7)); c.close(); } }), { status: 200 }); }) as unknown as typeof fetch;
const req: ChatRequest = { model: 'm', messages: [{ role: 'user', content: 'hi' }], tools: [{ name: 'f', description: 'd', parameters: {} }] };
describe('streaming', () => {
  it('openai: text deltas, tool call assembly, usage', async () => {
    const deltas: string[] = [];
    const r = await openai.chat(req, { apiKey: 'k', onTextDelta: d => deltas.push(d), fetch: chunked([
      { choices: [{ delta: { content: 'Hel' } }] }, { choices: [{ delta: { content: 'lo' } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'f', arguments: '{"a":' } }] } }] },
      { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '1}' } }] }, finish_reason: 'tool_calls' }] },
      { choices: [], usage: { prompt_tokens: 5, completion_tokens: 7 } }, '[DONE]']) });
    expect(deltas.join('')).toBe('Hello'); expect(r.text).toBe('Hello'); expect(r.toolCalls).toEqual([{ id: 'c1', name: 'f', args: { a: 1 } }]); expect(r.usage).toEqual({ inputTokens: 5, outputTokens: 7 }); expect(r.stopReason).toBe('tool_use');
  });
  it('anthropic: text + tool_use json assembly', async () => {
    const deltas: string[] = [];
    const r = await anthropic.chat(req, { apiKey: 'k', onTextDelta: d => deltas.push(d), fetch: chunked([
      { type: 'message_start', message: { usage: { input_tokens: 9 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hi ' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'there' } },
      { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'tu', name: 'f' } }, { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"x":' } }, { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '"y"}' } },
      { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 4 } }]) });
    expect(deltas.join('')).toBe('Hi there'); expect(r.toolCalls).toEqual([{ id: 'tu', name: 'f', args: { x: 'y' } }]); expect(r.usage).toEqual({ inputTokens: 9, outputTokens: 4 });
  });
  it('gemini: streams text and function calls, uses alt=sse url', async () => {
    let url = ''; const f = (async (u: any) => { url = String(u); return (await (sse([{ candidates: [{ content: { parts: [{ text: 'A' }] } }] }, { candidates: [{ content: { parts: [{ text: 'B' }, { functionCall: { name: 'f', args: { q: 1 } } }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } }]) as any)()); }) as unknown as typeof fetch;
    const deltas: string[] = []; const r = await gemini.chat(req, { apiKey: 'k', onTextDelta: d => deltas.push(d), fetch: f });
    expect(url).toContain(':streamGenerateContent?alt=sse'); expect(deltas.join('')).toBe('AB'); expect(r.toolCalls[0].args).toEqual({ q: 1 }); expect(r.usage.inputTokens).toBe(3);
  });
  it('stream HTTP error throws ProviderError', async () => {
    await expect(openai.chat(req, { apiKey: 'k', onTextDelta: () => {}, fetch: (async () => new Response('nope', { status: 429 })) as any })).rejects.toMatchObject({ status: 429 });
  });
});
