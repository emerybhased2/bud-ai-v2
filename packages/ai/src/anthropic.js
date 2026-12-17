import { postJson } from './http.js';
export const anthropic = {
    id: 'anthropic',
    async chat(req, o) {
        const messages = [];
        for (const m of req.messages) {
            if (m.role === 'user')
                messages.push({ role: 'user', content: m.content });
            else if (m.role === 'assistant') {
                const content = [];
                if (m.content)
                    content.push({ type: 'text', text: m.content });
                for (const t of m.toolCalls ?? [])
                    content.push({ type: 'tool_use', id: t.id, name: t.name, input: t.args });
                messages.push({ role: 'assistant', content });
            }
            else {
                const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content };
                const last = messages[messages.length - 1];
                if (last?.role === 'user' && Array.isArray(last.content))
                    last.content.push(block);
                else
                    messages.push({ role: 'user', content: [block] });
            }
        }
        const body = { model: req.model, max_tokens: req.maxTokens ?? 4096, messages, ...(req.system ? { system: req.system } : {}) };
        if (req.tools?.length)
            body.tools = req.tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters }));
        const r = await postJson('anthropic', `${o.baseUrl ?? 'https://api.anthropic.com'}/v1/messages`, { 'x-api-key': o.apiKey, 'anthropic-version': '2023-06-01' }, body, o.fetch, o.signal);
        const blocks = r.content ?? [];
        const toolCalls = blocks.filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, args: b.input ?? {} }));
        return { text: blocks.filter(b => b.type === 'text').map(b => b.text).join(''), toolCalls,
            stopReason: r.stop_reason === 'tool_use' ? 'tool_use' : r.stop_reason === 'max_tokens' ? 'length' : r.stop_reason === 'end_turn' ? 'stop' : 'other',
            usage: { inputTokens: r.usage?.input_tokens ?? 0, outputTokens: r.usage?.output_tokens ?? 0 } };
    },
};
