import type { Provider, ChatRequest, CallOptions, ChatResponse } from './types.js';
import { postJson, safeParse } from './http.js';
export const openai: Provider = {
  id: 'openai',
  async chat(req: ChatRequest, o: CallOptions): Promise<ChatResponse> {
    const messages: any[] = [];
    if (req.system) messages.push({ role: 'system', content: req.system });
    for (const m of req.messages) {
      if (m.role === 'user') messages.push({ role: 'user', content: m.content });
      else if (m.role === 'tool') messages.push({ role: 'tool', tool_call_id: m.toolCallId, content: m.content });
      else messages.push({ role: 'assistant', content: m.content || null, ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map(t => ({ id: t.id, type: 'function', function: { name: t.name, arguments: JSON.stringify(t.args) } })) } : {}) });
    }
    const body: any = { model: req.model, messages, ...(req.maxTokens ? { max_completion_tokens: req.maxTokens } : {}) };
    if (req.tools?.length) body.tools = req.tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
    const r = await postJson('openai', `${o.baseUrl ?? 'https://api.openai.com'}/v1/chat/completions`, { authorization: `Bearer ${o.apiKey}` }, body, o.fetch, o.signal);
    const c = r.choices?.[0]; const msg = c?.message ?? {};
    const toolCalls = (msg.tool_calls ?? []).map((t: any) => ({ id: t.id, name: t.function.name, args: safeParse(t.function.arguments) }));
    return { text: msg.content ?? '', toolCalls, stopReason: toolCalls.length ? 'tool_use' : c?.finish_reason === 'length' ? 'length' : c?.finish_reason === 'stop' ? 'stop' : 'other',
      usage: { inputTokens: r.usage?.prompt_tokens ?? 0, outputTokens: r.usage?.completion_tokens ?? 0 } };
  },
};
