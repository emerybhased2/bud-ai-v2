import type { Provider, ChatRequest, CallOptions, ChatResponse } from './types.js';
import { postJson, postSse, safeParse } from './http.js';
export const anthropic: Provider = {
  id: 'anthropic',
  async chat(req: ChatRequest, o: CallOptions): Promise<ChatResponse> {
    const messages: any[] = [];
    for (const m of req.messages) {
      if (m.role === 'user') messages.push({ role: 'user', content: m.content });
      else if (m.role === 'assistant') {
        const content: any[] = [];
        if (m.content) content.push({ type: 'text', text: m.content });
        for (const t of m.toolCalls ?? []) content.push({ type: 'tool_use', id: t.id, name: t.name, input: t.args });
        messages.push({ role: 'assistant', content });
      } else {
        const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content };
        const last = messages[messages.length - 1];
        if (last?.role === 'user' && Array.isArray(last.content)) last.content.push(block); else messages.push({ role: 'user', content: [block] });
      }
    }
    const body: any = { model: req.model, max_tokens: req.maxTokens ?? 4096, messages, ...(req.system ? { system: req.system } : {}) };
    if (req.tools?.length) body.tools = req.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (o.onTextDelta) {
      body.stream = true;
      let text = '', stop = '', inTok = 0, outTok = 0; const blocks: Record<number, { type: string; id?: string; name?: string; json: string }> = {};
      for await (const ev of postSse('anthropic', `${o.baseUrl ?? 'https://api.anthropic.com'}/v1/messages`, { 'x-api-key': o.apiKey, 'anthropic-version': '2023-06-01' }, body, o.fetch, o.signal)) {
        if (ev.type === 'message_start') inTok = ev.message?.usage?.input_tokens ?? 0;
        else if (ev.type === 'content_block_start') blocks[ev.index] = { type: ev.content_block.type, id: ev.content_block.id, name: ev.content_block.name, json: '' };
        else if (ev.type === 'content_block_delta') {
          if (ev.delta.type === 'text_delta') { text += ev.delta.text; o.onTextDelta(ev.delta.text); }
          else if (ev.delta.type === 'input_json_delta') blocks[ev.index].json += ev.delta.partial_json;
        } else if (ev.type === 'message_delta') { stop = ev.delta?.stop_reason ?? stop; outTok = ev.usage?.output_tokens ?? outTok; }
        else if (ev.type === 'error') throw new Error(`anthropic stream error: ${ev.error?.message}`);
      }
      const toolCalls = Object.values(blocks).filter(b => b.type === 'tool_use').map(b => ({ id: b.id!, name: b.name!, args: safeParse(b.json) }));
      return { text, toolCalls, stopReason: stop === 'tool_use' ? 'tool_use' : stop === 'max_tokens' ? 'length' : stop === 'end_turn' ? 'stop' : 'other', usage: { inputTokens: inTok, outputTokens: outTok } };
    }
    const r = await postJson('anthropic', `${o.baseUrl ?? 'https://api.anthropic.com'}/v1/messages`, { 'x-api-key': o.apiKey, 'anthropic-version': '2023-06-01' }, body, o.fetch, o.signal);
    const blocks: any[] = r.content ?? [];
    const toolCalls = blocks.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, args: b.input ?? {} }));
    return { text: blocks.filter(b => b.type === 'text').map(b => b.text).join(''), toolCalls,
      stopReason: r.stop_reason === 'tool_use' ? 'tool_use' : r.stop_reason === 'max_tokens' ? 'length' : r.stop_reason === 'end_turn' ? 'stop' : 'other',
      usage: { inputTokens: r.usage?.input_tokens ?? 0, outputTokens: r.usage?.output_tokens ?? 0 } };
  },
};
