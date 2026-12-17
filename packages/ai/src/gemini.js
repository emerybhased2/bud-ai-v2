import { postJson } from './http.js';
export const gemini = {
    id: 'gemini',
    async chat(req, o) {
        const contents = [];
        const push = (role, part) => { const l = contents[contents.length - 1]; if (l?.role === role)
            l.parts.push(part);
        else
            contents.push({ role, parts: [part] }); };
        for (const m of req.messages) {
            if (m.role === 'user')
                push('user', { text: m.content });
            else if (m.role === 'assistant') {
                if (m.content)
                    push('model', { text: m.content });
                for (const t of m.toolCalls ?? [])
                    push('model', { functionCall: { name: t.name, args: t.args } });
            }
            else
                push('user', { functionResponse: { name: m.name, response: { result: m.content } } });
        }
        const body = { contents, ...(req.system ? { systemInstruction: { parts: [{ text: req.system }] } } : {}), ...(req.maxTokens ? { generationConfig: { maxOutputTokens: req.maxTokens } } : {}) };
        if (req.tools?.length)
            body.tools = [{ functionDeclarations: req.tools.map(t => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
        const url = `${o.baseUrl ?? 'https://generativelanguage.googleapis.com'}/v1beta/models/${encodeURIComponent(req.model)}:generateContent`;
        const r = await postJson('gemini', url, { 'x-goog-api-key': o.apiKey }, body, o.fetch, o.signal);
        const cand = r.candidates?.[0];
        const parts = cand?.content?.parts ?? [];
        const toolCalls = parts.filter(p => p.functionCall).map((p, i) => ({ id: `gem_${i}_${p.functionCall.name}`, name: p.functionCall.name, args: p.functionCall.args ?? {} }));
        return { text: parts.filter(p => p.text).map(p => p.text).join(''), toolCalls,
            stopReason: toolCalls.length ? 'tool_use' : cand?.finishReason === 'MAX_TOKENS' ? 'length' : cand?.finishReason === 'STOP' ? 'stop' : 'other',
            usage: { inputTokens: r.usageMetadata?.promptTokenCount ?? 0, outputTokens: r.usageMetadata?.candidatesTokenCount ?? 0 } };
    },
};
