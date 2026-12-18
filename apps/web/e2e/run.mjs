// End-to-end: real Postgres + Redis + API + worker + Next server + Docker sandbox + real Chromium.
// Only the LLM is a local OpenAI-compatible mock. Requires: postgres, redis, docker daemon with node:22-alpine, API built, web built.
import { spawn, execSync } from 'node:child_process'; import http from 'node:http'; import { createRequire } from 'node:module'; import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
const require = createRequire(import.meta.url); const { chromium } = require('playwright');
const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://bloom:bloom@localhost:5432/bloom', MASTER_KEY: 'e2e-master-key-123456', PORT: '4000', OPENAI_BASE_URL: 'http://127.0.0.1:4199',
  SANDBOX_DRIVER: 'docker', WORKSPACES_DIR: mkdtempSync(path.join(tmpdir(), 'e2e-ws-')), WEB_ORIGIN: 'http://127.0.0.1:3100', API_ORIGIN: 'http://127.0.0.1:4000', NEXT_PUBLIC_API_WS: 'ws://127.0.0.1:4000' };
const GH = mkdtempSync(path.join(tmpdir(), 'e2e-gh-')); env.GITHUB_GIT_BASE = `file://${GH}`; env.GITHUB_API_BASE = 'http://127.0.0.1:4198';
const ghApi = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => { res.setHeader('content-type', 'application/json');
  if (req.url === '/user') return res.end(JSON.stringify({ login: 'e2e' })); if (req.url === '/user/repos') { const n = JSON.parse(b).name; execSync(`git init --bare -b main ${GH}/e2e/${n}.git`, { stdio: 'ignore' }); return res.end(JSON.stringify({ full_name: `e2e/${n}` })); } res.statusCode = 404; res.end('{}'); }); }).listen(4198);
const procs = []; let apiOut = '';
const sh = (cmd, args, cwd, onOut) => { const p = spawn(cmd, args, { cwd, env, stdio: 'pipe', detached: true }); p.stdout.on('data', d => onOut?.(String(d))); p.stderr.on('data', d => process.env.E2E_DEBUG && process.stderr.write(d)); procs.push(p); return p; };

// Task 63: structural accessibility audit (no axe offline): names for controls, alt text, one h1, landmarks, unique ids, lang.
async function a11y(page, name) {
  const bad = await page.evaluate(() => {
    const out = []; const nameOf = el => (el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') && document.getElementById(el.getAttribute('aria-labelledby'))?.textContent || el.labels?.[0]?.textContent || el.textContent || el.getAttribute('title') || el.getAttribute('placeholder') || el.value || '').trim();
    for (const el of document.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]),select,textarea')) if (!nameOf(el)) out.push(`unnamed field <${el.tagName.toLowerCase()} ${el.id || el.type}>`);
    for (const el of document.querySelectorAll('button,a[href],[role=button],[role=tab]')) if (!nameOf(el) && !el.querySelector('img[alt]')) out.push(`unnamed ${el.tagName.toLowerCase()}`);
    for (const el of document.querySelectorAll('img')) if (!el.hasAttribute('alt')) out.push('img without alt');
    if (document.querySelectorAll('h1').length !== 1) out.push(`h1 count ${document.querySelectorAll('h1').length}`);
    if (!document.documentElement.lang) out.push('no lang'); if (!document.querySelector('main,[role=main]')) out.push('no <main> landmark');
    const ids = [...document.querySelectorAll('[id]')].map(e => e.id); for (const d of new Set(ids.filter((x, i) => ids.indexOf(x) !== i))) out.push(`duplicate id ${d}`);
    return out;
  });
  ok(bad.length === 0, `a11y: ${name}${bad.length ? ' — ' + bad.join('; ') : ''}`);
}
const mock = http.createServer((req, res) => { let b = ''; req.on('data', d => b += d); req.on('end', () => {
  const body = JSON.parse(b); const msgs = body.messages; const lastUser = [...msgs].reverse().find(m => m.role === 'user')?.content ?? '';
  const after = msgs.slice(msgs.lastIndexOf([...msgs].reverse().find(m => m.role === 'user')) ); const toolsDone = msgs.filter(m => m.role === 'tool').length; const lastUserIdx = msgs.map(m => m.role).lastIndexOf('user'); const doneSince = msgs.slice(lastUserIdx).filter(m => m.role === 'tool').length;
  const sse = (chunks) => { res.setHeader('content-type', 'text/event-stream'); for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`); res.end('data: [DONE]\n\n'); };
  const call = (name, args) => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: `c${doneSince}`, function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] }, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 20 } }]);
  const say = (t) => sse([{ choices: [{ delta: { content: t.slice(0, 5) } }] }, { choices: [{ delta: { content: t.slice(5) }, finish_reason: 'stop' }] }, { choices: [], usage: { prompt_tokens: 50, completion_tokens: 5 } }]);
  if (!body.stream) return res.end('{}');
  if (/WORKER-E2E/.test(lastUser)) return say('Worker finished: answer is 42.');
  if (/server/i.test(lastUser)) { if (doneSince === 0) return call('write_file', { path: 'server.js', content: 'require("http").createServer((q,s)=>s.end("<h1>hello-preview</h1>")).listen(3000,"0.0.0.0")' }); if (doneSince === 1) return call('start_server', { command: 'node server.js', port: 3000 }); return say('Server is running.'); }
  if (doneSince === 0) return call('write_file', { path: 'index.html', content: '<html><body><h1 id="hi">Hello from Bloom</h1></body></html>' });
  return say('Built your page.'); }); }).listen(4199);
const waitFor = async (url) => { for (let i = 0; i < 80; i++) { try { if ((await fetch(url)).status < 500) return; } catch {} await new Promise(r => setTimeout(r, 500)); } throw new Error('timeout ' + url); };
const ok = (c, m) => { if (!c) throw new Error('FAIL: ' + m); console.log('✓', m); };
const mailLink = async (re, sinceLen) => { for (let i = 0; i < 40; i++) { const m = re.exec(apiOut.slice(sinceLen)); if (m) return m[0]; await new Promise(r => setTimeout(r, 250)); } throw new Error('mail not found ' + re); };
let code = 0;
try {
  sh('node', ['../api/dist/server.js'], '.', d => apiOut += d); sh('pnpm', ['exec', 'next', 'start', '-p', '3100'], '.');
  await waitFor('http://127.0.0.1:4000/health'); await waitFor('http://127.0.0.1:3100/login');
  const browser = await chromium.launch(); const page = await browser.newPage(); let dlgText = null; page.on('dialog', d => d.accept(dlgText ?? (d.defaultValue() || 'notes/todo.md')));
  const email = `e2e${Date.now()}@x.dev`; const WEB = 'http://127.0.0.1:3100';
  await page.goto(`${WEB}/`); await page.waitForURL('**/login');
  await page.getByText('Need an account? Register').click();
  await page.getByPlaceholder('Email').fill(email); await page.getByPlaceholder(/Password/).fill('password123'); await page.getByRole('button', { name: 'Create account' }).click();
  await page.waitForURL('**/dashboard'); ok(true, 'register → dashboard');
  // email verification
  const vlink = await mailLink(/http:\/\/127\.0\.0\.1:3100\/verify\?token=[\w-]+/, 0); await page.goto(vlink); await page.getByText('Email verified').waitFor(); ok(true, 'email verification link works');
  await page.goto(`${WEB}/dashboard`);
  // settings: provider key + workspace rename
  await page.getByRole('link', { name: 'Settings' }).click(); await page.waitForURL('**/settings');
  await page.getByRole('button', { name: 'Workspace' }).click(); await page.getByLabel('Workspace name').fill('E2E Space'); await page.getByRole('button', { name: 'Rename' }).click(); await page.waitForTimeout(400);
  await page.getByRole('button', { name: 'Providers' }).click(); await page.getByPlaceholder('API key').nth(0).fill('sk-e2e-key-1234567890'); await page.getByRole('button', { name: 'Save' }).nth(0).click();
  await page.getByText('configured (…7890)').waitFor(); ok(true, 'settings: workspace rename + provider key saved (hint only)'); await a11y(page, 'settings');
  await page.getByRole('button', { name: 'Billing' }).click(); await page.getByText('Plan: Free').waitFor(); ok(true, 'billing tab shows plan/usage');
  await page.goto(`${WEB}/dashboard`);
  await page.getByPlaceholder('A todo app').fill('Make a hello page'); await page.getByRole('combobox').nth(1).selectOption('openai');
  await page.getByRole('button', { name: 'Build it' }).click();
  await page.waitForURL('**/projects/*'); ok(true, 'project created, workbench open');
  await page.getByText('Built your page.').waitFor({ timeout: 40000 }); ok(true, 'agent response streamed to chat (queued run via BullMQ)');
  await page.getByText('✓ write_file').waitFor(); ok(true, 'tool activity shown');
  await page.getByRole('button', { name: 'index.html', exact: true }).click();
  await page.locator('.monaco-editor').waitFor({ timeout: 20000 }); ok(true, 'Monaco rendered');
  await page.getByRole('button', { name: 'Preview' }).click();
  const fr = page.frameLocator('iframe[title=preview]'); await fr.locator('#hi').waitFor(); ok((await fr.locator('#hi').textContent()) === 'Hello from Bloom', 'static preview renders generated page');
  await page.getByRole('button', { name: 'mobile' }).click(); ok(Math.round((await page.locator('iframe[title=preview]').boundingBox()).width) <= 390, 'mobile viewport width');
  const [shot] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Screenshot' }).click()]); const sp = await shot.path(); ok(/\.png$/.test(shot.suggestedFilename()) && (await import('node:fs')).readFileSync(sp).subarray(1, 4).toString() === 'PNG', 'preview screenshot (server-side Chromium) downloads as a PNG');
  await page.getByRole('button', { name: 'Debug with AI' }).click(); await page.waitForFunction(() => /Hello from Bloom/.test(document.querySelector('textarea')?.value ?? '')); ok(true, 'Debug with AI: headless-browser report (visible text) lands in the chat prompt');
  await page.getByRole('button', { name: 'Code' }).click();
  // file ops + content search
  await page.getByLabel('New file').click(); await page.getByRole('button', { name: 'notes/todo.md', exact: true }).waitFor(); ok(true, 'new file created');
  await page.getByRole('textbox', { name: 'Search' }).fill('Hello from'); await page.getByRole('button', { name: 'Switch to content search' }).click(); await page.getByText('index.html:1').waitFor(); ok(true, 'content search finds text');
  await page.getByRole('textbox', { name: 'Search' }).fill(''); await page.getByRole('button', { name: 'Switch to filename filter' }).click();
  // second run: dev server + terminal + live preview
  await page.getByPlaceholder('Ask Bloom').fill('Start a server on port 3000'); await page.getByRole('button', { name: /Send/ }).click();
  await page.getByText('Server is running.').waitFor({ timeout: 90000 }); ok(true, 'agent started a dev server inside the container (start_server)');
  await page.getByRole('button', { name: 'Terminal' }).click(); await page.getByText('Terminal · open').waitFor({ timeout: 30000 }); ok(true, 'terminal websocket connected');
  await page.locator('.xterm-helper-textarea').focus(); await page.waitForTimeout(800); await page.keyboard.type('ls && echo TERM-$((20+22))\n');
  await page.locator('.xterm-rows').getByText(/TERM-42/).first().waitFor({ timeout: 20000 }); ok((await page.locator('.xterm-rows').innerText()).includes('server.js'), 'xterm shows live shell output from the container');
  await page.getByRole('button', { name: 'Preview' }).click(); await page.getByRole('button', { name: 'Live (dev server)' }).click();
  const live = page.frameLocator('iframe[title="live preview"]'); await live.getByText('hello-preview').waitFor({ timeout: 20000 }); ok(true, 'live preview proxies the running dev server');
  await page.getByRole('button', { name: 'Code' }).click(); await page.locator('.xterm-helper-textarea').focus(); await page.keyboard.type('echo made-in-terminal > from_term.txt\n'); await page.waitForTimeout(4500);
  await page.reload(); await page.getByRole('button', { name: 'from_term.txt', exact: true }).waitFor({ timeout: 15000 }); ok(true, 'terminal-created file synced back to project');
  await page.getByText('Built your page.').first().waitFor({ timeout: 15000 }); ok(true, 'conversation restored after reload');
  await page.getByRole('button', { name: '＋ Checkpoint' }).click(); await page.waitForTimeout(500);
  ok((await page.getByLabel('Restore checkpoint').locator('option').count()) === 2, 'checkpoint created');
  // Phase 6: integrations, git, GitHub push, deploy panel, bundle
  await page.getByRole('button', { name: 'Git', exact: true }).click(); await page.getByTestId('git-panel').waitFor(); await page.getByText('index.html', { exact: true }).first().waitFor();
  await page.getByLabel('Commit message').fill('first commit'); await page.getByRole('button', { name: 'Commit all' }).click(); await page.getByText('Committed').waitFor(); await page.getByText('first commit').first().waitFor(); ok(true, 'git panel: dirty files listed, commit made, history shows it');
  await page.getByLabel('New branch name').fill('feature-x'); await page.getByRole('button', { name: /Create & switch/ }).click(); await page.getByText('branch: feature-x').waitFor(); ok(true, 'git panel: branch created and checked out');
  await page.getByRole('button', { name: 'checkout' }).click(); await page.getByText('branch: main').waitFor(); ok(true, 'git panel: checkout back to main');
  await page.getByLabel('New repo name').fill('app'); await page.getByRole('button', { name: 'Create repo' }).click(); await page.getByText(/connect GitHub in Settings/).first().waitFor(); ok(true, 'github create without integration is refused with guidance');
  const projUrl = page.url(); await page.goto(`${WEB}/settings`); await page.getByRole('button', { name: 'Integrations' }).click(); await page.getByLabel('GitHub Personal access token').fill('ghp_e2etoken1234567890'); await page.getByTestId('integration-github').getByRole('button', { name: 'Connect' }).click(); await page.getByText('connected (e2e …7890)').waitFor(); ok(true, 'settings: GitHub integration verified + stored (hint only)');
  await page.goto(projUrl); await page.getByRole('button', { name: 'Git', exact: true }).click(); await page.getByLabel('New repo name').fill('app'); await page.getByRole('button', { name: 'Create repo' }).click(); await page.getByText('Linked to').waitFor(); await page.getByRole('button', { name: 'Push', exact: true }).click(); await page.getByText('Pushed').waitFor();
  ok(execSync(`git --git-dir=${GH}/e2e/app.git log main --format=%s`).toString().includes('first commit'), 'GitHub: repo created + commit pushed to the remote');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download ZIP' }).click()]); ok(/\.zip$/.test(dl.suggestedFilename()), 'ZIP export downloads');
  await page.getByRole('button', { name: 'Deploy', exact: true }).click(); await page.getByTestId('deploy-panel').waitFor(); await page.getByRole('button', { name: 'Deploy', exact: true }).nth(1).click(); await page.getByText(/not connected/).waitFor(); ok(true, 'deploy without credentials is refused with guidance');
  const [bd] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Self-host bundle/ }).click()]); ok(/bundle\.zip$/.test(bd.suggestedFilename()), 'self-host bundle downloads');
  // Phase 5: template generators + validation (runs the template's own tests inside the Docker sandbox)
  await page.goto(`${WEB}/dashboard`); await page.getByLabel('Starter template').selectOption({ label: 'Node REST API' }); await page.getByRole('button', { name: 'Create without AI' }).click(); await page.waitForURL(/\/projects\//);
  await page.getByRole('button', { name: 'src/app.js', exact: true }).waitFor(); ok(true, 'project created from the "Node REST API" template');
  await page.getByLabel('Add template').selectOption({ label: '＋ Auth module (passwords + signed sessions)' }); await page.getByRole('button', { name: 'src/auth.js', exact: true }).waitFor(); ok(true, 'add-on template merged into the project');
  await page.getByRole('button', { name: 'Validate' }).click(); await page.getByTestId('validation').getByText(/PASSED/).waitFor({ timeout: 90000 }); ok((await page.getByTestId('validation').innerText()).includes('npm test'), 'validate: template builds & its tests pass in the sandbox');
  await page.getByRole('button', { name: 'Code' }).click(); await page.getByRole('button', { name: 'src/app.js', exact: true }).click(); await page.waitForTimeout(1500);
  await page.evaluate(() => (window).monaco?.editor.getModels()[0].setValue('export const x = ;')); await page.waitForTimeout(300); await page.keyboard.press('Control+s'); await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Validate' }).click(); await page.getByTestId('validation').getByText(/FAILED/).waitFor({ timeout: 90000 }); ok(true, 'validate: a syntax error is reported as FAILED');
  // dashboard: rename + delete a project
  await page.goto(`${WEB}/dashboard`); await page.getByTestId('project-card').first().waitFor(); const n0 = await page.getByTestId('project-card').count();
  dlgText = 'Renamed By E2E'; await page.getByTestId('project-card').first().getByRole('button', { name: /^Rename/ }).click(); await page.getByText('Renamed By E2E').waitFor(); ok(true, 'dashboard: project renamed'); dlgText = null;
  await page.getByRole('button', { name: 'Delete Renamed By E2E' }).click(); await page.waitForFunction(n => document.querySelectorAll('[data-testid=project-card]').length === n - 1, n0); ok(true, 'dashboard: project deleted');
  // Phase 7: AI Worker UI
  await page.goto(`${WEB}/dashboard`); await page.waitForTimeout(800); await a11y(page, 'dashboard'); await page.getByRole('link', { name: 'AI Worker', exact: true }).click(); await page.waitForURL('**/worker');
  await page.waitForTimeout(500); await a11y(page, 'worker (tasks)'); await page.getByTestId('wtab-skills').click(); await a11y(page, 'worker (skills)'); await page.getByLabel('Skill name').fill('house-style'); await page.getByLabel('Skill description').fill('How we write'); await page.getByLabel('Skill instructions').fill('Be brief.'); await page.getByRole('button', { name: 'Add skill' }).click(); await page.getByTestId('skill-list').getByText('house-style').waitFor(); ok(true, 'worker: skill created');
  await page.getByTestId('wtab-memory').click(); await page.getByLabel('Memory text').fill('Prefers EUR'); await page.getByRole('button', { name: 'Remember' }).click(); await page.getByTestId('memory-list').getByText('Prefers EUR').waitFor(); ok(true, 'worker: memory saved');
  await page.getByTestId('wtab-automations').click(); await page.getByLabel('Automation name').fill('nightly'); await page.getByLabel('Automation prompt').fill('WORKER-E2E nightly'); await page.getByLabel('Cron').fill('0 3 * * *'); await page.getByRole('button', { name: 'Create automation' }).click(); await page.getByTestId('automation-list').getByText('nightly').waitFor(); ok(true, 'worker: cron automation created');
  await page.getByTestId('wtab-machines').click(); await page.getByRole('button', { name: 'Generate pairing code' }).click(); ok(/^[A-Z0-9-]{6,}$/i.test((await page.getByTestId('pair-code').innerText()).trim()), 'worker: machine pairing code shown');
  await page.getByTestId('wtab-channels').click(); await page.getByRole('button', { name: 'Link Telegram' }).click(); ok(/\/link/.test(await page.getByTestId('link-code').innerText()), 'worker: telegram link code shown');
  await page.getByTestId('wtab-tasks').click(); await page.getByLabel('Provider').first().selectOption('openai'); await page.getByLabel('Task prompt').fill('WORKER-E2E what is the answer?'); await page.getByRole('button', { name: 'Start task' }).click();
  await page.getByTestId('task-result').getByText('answer is 42').waitFor({ timeout: 60000 }); ok((await page.getByTestId('task-status').innerText()).includes('COMPLETED'), 'worker: task ran to completion and result shown');
  // password reset
  const before = apiOut.length; await page.evaluate(() => localStorage.clear()); await page.goto(`${WEB}/forgot`); await page.getByPlaceholder('Email').fill(email); await page.getByRole('button', { name: 'Send reset link' }).click();
  const rlink = await mailLink(/http:\/\/127\.0\.0\.1:3100\/reset\?token=[\w-]+/, before); await page.goto(rlink); await page.getByPlaceholder(/New password/).fill('brandnewpass1'); await page.getByRole('button', { name: 'Update password' }).click(); await page.waitForURL('**/login');
  await page.getByPlaceholder('Email').fill(email); await page.getByPlaceholder(/Password/).fill('brandnewpass1'); await page.getByRole('button', { name: 'Sign in' }).click(); await page.waitForURL('**/dashboard'); ok(true, 'password reset → login with new password');
  await browser.close();
} catch (e) { console.error(e); code = 1; } finally { procs.forEach(p => { try { process.kill(-p.pid, 'SIGTERM'); } catch { p.kill(); } }); mock.close(); ghApi.close(); try { (await import('node:child_process')).execSync("docker ps -aq --filter label=bloom=1 | xargs -r docker rm -f", { stdio: 'ignore' }); } catch {} process.exit(code); }
