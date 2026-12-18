import type { Provider } from '@bloom/ai';
/** Self-test providers: `oracle` solves every case (so checks must pass); `lazy` does nothing (so checks must fail). Proves the judges are neither vacuous nor broken. */
const SOLUTIONS: Record<string, { path: string; content: string }[]> = {
  'fizzbuzz.js': [{ path: 'fizzbuzz.js', content: 'for (let i=1;i<=15;i++) console.log(i%15===0?"FizzBuzz":i%3===0?"Fizz":i%5===0?"Buzz":String(i));' }],
  'index.html': [{ path: 'index.html', content: '<!doctype html><html><head><title>Todo</title></head><body><h1>Todo</h1><input id="new"><button id="add">Add</button></body></html>' }],
  'sum.js': [{ path: 'sum.js', content: 'exports.sumTo = n => { let s = 0; for (let i = 1; i <= n; i++) s += i; return s; };' }],
  'greet.js': [{ path: 'greet.js', content: 'module.exports = function greet(name) { return `Hello, ${name}`; };' }],
  'utils.js': [{ path: 'utils.js', content: 'exports.double = x => x * 2;\nexports.slugify = s => s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");' }],
  'server.js': [{ path: 'server.js', content: 'require("http").createServer((q,s)=>{ if(q.url==="/health"){s.setHeader("content-type","application/json");return s.end(JSON.stringify({ok:true}));} s.statusCode=404; s.end("no"); }).listen(process.env.PORT);' }],
};
const pick = (prompt: string) => Object.keys(SOLUTIONS).find(k => prompt.includes(k)) ?? (prompt.includes('app.js') ? 'greet.js' : '');
export const oracle: Provider = { id: 'openai', async chat(req: any) {
  const first = req.messages.find((m: any) => m.role === 'user')?.content ?? ''; const done = req.messages.some((m: any) => m.role === 'tool');
  const key = pick(first); if (done || !key) return { text: 'done', toolCalls: [], stopReason: 'end', usage: { inputTokens: 10, outputTokens: 5 } } as any;
  return { text: '', toolCalls: SOLUTIONS[key].map((a, i) => ({ id: `o${i}`, name: 'write_file', args: a })), stopReason: 'tool_use', usage: { inputTokens: 10, outputTokens: 5 } } as any; } };
export const lazy: Provider = { id: 'openai', async chat() { return { text: 'I did nothing', toolCalls: [], stopReason: 'end', usage: { inputTokens: 1, outputTokens: 1 } } as any; } };
