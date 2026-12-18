import { describe, it, expect } from 'vitest';
import { mkdtempSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { ProcessSandbox } from '@bloom/sandbox';
import { listTemplates, getTemplate, planTemplate } from '@bloom/templates';
import { validateProject, checkHtml, renderValidation } from './validate.js';

const fresh = () => new ProcessSandbox(mkdtempSync(path.join(tmpdir(), 'val-'))).init();
async function apply(sb: ProcessSandbox, id: string) { const existing: Record<string, string> = {}; for (const f of await sb.listFiles('.')) existing[f] = f === 'package.json' ? await sb.readFile(f) : ''; const plan = planTemplate(getTemplate(id)!, existing); for (const [p, c] of Object.entries(plan.write)) await sb.writeFile(p, c); }
const status = (r: Awaited<ReturnType<typeof validateProject>>, id: string) => r.checks.find(c => c.id === id)?.status;

describe('every shipped template is real: it validates, and its own tests pass', () => {
  for (const t of listTemplates().filter(t => !t.addon)) it(t.id, async () => {
    const sb = await fresh(); await apply(sb, t.id); const r = await validateProject(sb);
    expect(r.ok, renderValidation(r)).toBe(true); if (t.packageJson?.scripts?.test) expect(status(r, 'test')).toBe('pass');
  }, 120_000);
  for (const id of ['addon-auth', 'addon-payments-stripe']) it(`${id} on node-api: tests (incl. its own) pass`, async () => {
    const sb = await fresh(); await apply(sb, 'node-api'); await apply(sb, id); const r = await validateProject(sb); expect(r.ok, renderValidation(r)).toBe(true); expect(status(r, 'test')).toBe('pass'); expect((await sb.listFiles('test')).length).toBeGreaterThanOrEqual(2);
  }, 120_000);
  it('addon-db-prisma: schema checked, install skipped without network', async () => {
    const sb = await fresh(); await apply(sb, 'node-api'); await apply(sb, 'addon-db-prisma'); const r = await validateProject(sb); expect(status(r, 'prisma')).toBe('pass'); expect(status(r, 'install')).toBe('skip'); expect(status(r, 'test')).toBe('skip'); expect(r.ok).toBe(true);
  });
});

describe('validator catches real problems', () => {
  it('syntax error, bad JSON, secret, missing asset, failing tests, .env', async () => {
    const sb = await fresh(); await apply(sb, 'node-api');
    await sb.writeFile('src/broken.js', 'const x = ;'); await sb.writeFile('data.json', '{nope'); await sb.writeFile('src/cfg.js', "export const k = 'sk_live_" + 'a'.repeat(24) + "';"); await sb.writeFile('index.html', '<!doctype html><html lang="en"><head><meta name="viewport" content="x"><title>t</title></head><body><img src="missing.png"><div></body></html>'); await sb.writeFile('.env', 'X=1');
    await sb.writeFile('test/fail.test.js', "import {test} from 'node:test'; import assert from 'node:assert'; test('boom',()=>assert.equal(1,2));");
    const r = await validateProject(sb); expect(r.ok).toBe(false);
    expect(status(r, 'js-syntax')).toBe('fail'); expect(status(r, 'json')).toBe('fail'); expect(status(r, 'secrets')).toBe('fail'); expect(status(r, 'refs')).toBe('fail'); expect(status(r, 'test')).toBe('fail'); expect(status(r, 'env-committed')).toBe('warn'); expect(status(r, 'html')).toBe('warn');
    expect(r.checks.find(c => c.id === 'js-syntax')!.detail).toContain('broken.js'); expect(r.checks.find(c => c.id === 'secrets')!.detail).toContain('Stripe live'); expect(r.checks.find(c => c.id === 'test')!.detail).toContain('boom'); expect(r.summary).toMatch(/^FAILED/);
  }, 120_000);
  it('empty project fails; chrome manifest without version fails', async () => {
    const sb = await fresh(); expect((await validateProject(sb)).ok).toBe(false);
    await sb.writeFile('manifest.json', '{"manifest_version":3,"name":"x"}'); expect(status(await validateProject(sb), 'chrome-manifest')).toBe('fail');
  });
  it('checkHtml', () => { expect(checkHtml('<html lang=en><head><title>x</title><meta name=viewport content=a></head><body><p>hi<div><span></div></body></html>').join()).toContain('span'); expect(checkHtml('<ul><li>a<li>b</ul>')).toEqual([]); expect(checkHtml('</div>')).toContain('stray </div>'); });
});
