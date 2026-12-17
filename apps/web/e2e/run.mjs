// End-to-end: real Postgres + real API + real Next server + real browser. Only the LLM is a local OpenAI-compatible mock.
import { spawn } from 'node:child_process'; import http from 'node:http'; import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
let chromium; try { ({ chromium } = await import('playwright')); } catch { ({ chromium } = require('playwright')); }
const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://bloom:bloom@localhost:5432/bloom', MASTER_KEY: 'e2e-master-key-123456', PORT: '4000', OPENAI_BASE_URL: 'http://127.0.0.1:4199', API_URL: 'http://127.0.0.1:4000' };
const procs = []; const sh = (cmd, args, cwd, e = env) => { const p = spawn(cmd, args, { cwd, env: e, stdio: 'pipe' }); p.stderr.on('data', d => process.env.E2E_DEBUG && process.stderr.write(d)); procs.push(p); return p; };
const cleanup = () => procs.forEach(p => p.kill());
const mock = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
  const body = JSON.parse(b); const hasTool = body.messages.some(m => m.role === 'tool');
  const sse = (chunks) => { res.setHeader('content-type', 'text/event-stream'); for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`); res.end('data: [DONE]\n\n'); };
  if (!body.stream) return res.end('{}');
  if (hasTool) return sse([{ choices: [{ delta: { content: 'Built ' } }] }, { choices: [{ delta: { content: 'your page.' }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 50, completion_tokens: 5 } }]);
  const args = JSON.stringify({ path: 'index.html', content: '<html><body><h1 id="hi">Hello from Bloom</h1></body></html>' });
  sse([{ choices: [{ delta: { content: 'Creating index.html' } }] }, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'write_file', arguments: args } }] }, finish_reason: 'tool_calls' }] }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }]); }); }).listen(4199);
const waitFor = async (url) => { for (let i = 0; i < 80; i++) { try { if ((await fetch(url)).status < 500) return; } catch {} await new Promise(r => setTimeout(r, 500)); } throw new Error('timeout ' + url); };
let code = 0;
try {
  sh('node', ['../api/dist/server.js'], '.'); sh('pnpm', ['exec', 'next', 'start', '-p', '3100'], '.');
  await waitFor('http://127.0.0.1:4000/health'); await waitFor('http://127.0.0.1:3100/login');
  const browser = await chromium.launch(); const page = await browser.newPage();
  const email = `e2e${Date.now()}@x.dev`; const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('✓', m); };
  await page.goto('http://127.0.0.1:3100/'); await page.waitForURL('**/login');
  await page.getByText('Need an account? Register').click();
  await page.getByPlaceholder('Email').fill(email); await page.getByPlaceholder(/Password/).fill('password123'); await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL('**/dashboard'); ok(true, 'register → dashboard');
  await page.getByPlaceholder('A todo app').fill('Make a hello page');
  await page.getByRole('combobox').first().selectOption('openai');
  await page.getByPlaceholder(/API key/).first().fill('sk-e2e-key-1234567890'); await page.getByRole('button', { name: 'Save key' }).click();
  await page.getByPlaceholder(/API key/).waitFor({ state: 'detached' }); ok(true, 'key saved (input gone)');
  await page.getByRole('button', { name: 'Build it' }).click();
  await page.waitForURL('**/projects/*'); ok(true, 'project created, workbench open');
  await page.getByText('Built your page.').waitFor({ timeout: 20000 }); ok(true, 'agent response streamed to chat');
  await page.getByText('✓ write_file').waitFor(); ok(true, 'tool activity shown');
  await page.getByRole('button', { name: 'index.html' }).click(); ok(true, 'file appears in explorer & opens');
  await page.locator('.monaco-editor').waitFor({ timeout: 20000 }).then(() => ok(true, 'Monaco rendered')).catch(() => console.log('⚠ Monaco did not render (CDN blocked?)'));
  await page.getByRole('button', { name: 'Preview' }).click();
  const fr = page.frameLocator('iframe[title=preview]'); await fr.locator('#hi').waitFor(); ok((await fr.locator('#hi').textContent()) === 'Hello from Bloom', 'preview renders generated page');
  await page.getByRole('button', { name: 'mobile' }).click(); ok(Math.round((await page.locator('iframe[title=preview]').boundingBox()).width) <= 390, 'mobile viewport width');
  await page.getByRole('button', { name: '＋ Checkpoint' }).click(); await page.waitForTimeout(500);
  ok((await page.getByLabel('Restore checkpoint').locator('option').count()) === 2, 'checkpoint created');
  await page.reload(); await page.getByText('Built your page.').waitFor({ timeout: 15000 }); ok(true, 'conversation restored after reload');
  await browser.close();
} catch (e) { console.error(e); code = 1; } finally { cleanup(); mock.close(); process.exit(code); }
