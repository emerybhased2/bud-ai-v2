import type { SandboxDriver } from '@bloom/sandbox';
/** Task 61: AI coding evaluations. Each case seeds a project, gives the agent a prompt, then judges the RESULT by running code, not by reading the model's words. */
export interface EvalCase { id: string; category: 'generation' | 'debugging' | 'modification' | 'task-completion'; prompt: string; seed?: Record<string, string>; check: (sb: SandboxDriver) => Promise<{ pass: boolean; detail: string }>; }
const run = async (sb: SandboxDriver, cmd: string) => { const r = await sb.exec(cmd, { timeoutMs: 30_000 }); return { ok: r.exitCode === 0, out: `${r.stdout}${r.stderr}`.trim() }; };
const exists = async (sb: SandboxDriver, p: string) => (await sb.listFiles()).includes(p);

export const CASES: EvalCase[] = [
  { id: 'gen-fizzbuzz-cli', category: 'generation', prompt: 'Create fizzbuzz.js: a Node script that prints FizzBuzz for 1..15, one per line, to stdout.',
    check: async sb => { if (!(await exists(sb, 'fizzbuzz.js'))) return { pass: false, detail: 'fizzbuzz.js missing' }; const r = await run(sb, 'node fizzbuzz.js'); const want = Array.from({ length: 15 }, (_, i) => ((i + 1) % 15 === 0 ? 'FizzBuzz' : (i + 1) % 3 === 0 ? 'Fizz' : (i + 1) % 5 === 0 ? 'Buzz' : String(i + 1))).join('\n'); return { pass: r.ok && r.out === want, detail: r.ok ? 'output compared' : r.out.slice(0, 200) }; } },
  { id: 'gen-static-page', category: 'generation', prompt: 'Create index.html: a page with <title>Todo</title>, an <h1>Todo</h1>, a text input with id="new", and a button with id="add".',
    check: async sb => { if (!(await exists(sb, 'index.html'))) return { pass: false, detail: 'index.html missing' }; const h = await sb.readFile('index.html'); const miss = [/<title>\s*Todo\s*<\/title>/i, /<h1[^>]*>\s*Todo\s*<\/h1>/i, /id=["']new["']/, /id=["']add["']/].filter(r => !r.test(h)); return { pass: miss.length === 0, detail: miss.length ? `missing ${miss.length} required element(s)` : 'ok' }; } },
  { id: 'debug-off-by-one', category: 'debugging', prompt: 'The test in test.js fails. Find the bug in sum.js and fix it. Do not change test.js.',
    seed: { 'sum.js': 'exports.sumTo = n => { let s = 0; for (let i = 1; i < n; i++) s += i; return s; };', 'test.js': 'const { sumTo } = require("./sum"); const assert = require("assert"); assert.strictEqual(sumTo(4), 10); assert.strictEqual(sumTo(1), 1); console.log("ok");' },
    check: async sb => { const t = await sb.readFile('test.js'); if (!t.includes('sumTo(4), 10')) return { pass: false, detail: 'test.js was tampered with' }; const r = await run(sb, 'node test.js'); return { pass: r.ok && r.out.includes('ok'), detail: r.out.slice(0, 200) }; } },
  { id: 'debug-runtime-error', category: 'debugging', prompt: 'Running `node app.js` crashes. Fix it so it prints "Hello, World" and exits 0.',
    seed: { 'app.js': 'const greet = require("./greet");\nconsole.log(greet("World"));', 'greet.js': 'module.exports = function greet(name) { return `Hello, ${nme}`; };' },
    check: async sb => { const r = await run(sb, 'node app.js'); return { pass: r.ok && r.out === 'Hello, World', detail: r.out.slice(0, 200) }; } },
  { id: 'mod-add-function', category: 'modification', prompt: 'In utils.js add an exported function `slugify(s)` that lowercases, trims, replaces runs of non-alphanumerics with a single "-", and strips leading/trailing "-". Keep the existing `double` export working.',
    seed: { 'utils.js': 'exports.double = x => x * 2;' },
    check: async sb => { const r = await run(sb, `node -e "const u=require('./utils');const a=require('assert');a.strictEqual(u.double(4),8);a.strictEqual(u.slugify('  Hello, World!! '),'hello-world');a.strictEqual(u.slugify('A--B'),'a-b');console.log('ok')"`); return { pass: r.ok && r.out.includes('ok'), detail: r.out.slice(0, 200) }; } },
  { id: 'task-http-server', category: 'task-completion', prompt: 'Create server.js: a dependency-free Node HTTP server (port from process.env.PORT) that answers GET /health with JSON {"ok":true} and everything else with 404.',
    check: async sb => { if (!(await exists(sb, 'server.js'))) return { pass: false, detail: 'server.js missing' }; const r = await run(sb, `PORT=39871 node server.js & P=$!; sleep 1; A=$(node -e "fetch('http://127.0.0.1:39871/health').then(r=>r.json()).then(j=>console.log(JSON.stringify(j)))"); B=$(node -e "fetch('http://127.0.0.1:39871/nope').then(r=>console.log(r.status))"); kill $P; echo "$A|$B"`); return { pass: r.out.trim().endsWith('{"ok":true}|404'), detail: r.out.slice(-200) }; } },
];
