import { describe, it, expect } from 'vitest';
import { listTemplates, getTemplate, planTemplate, catalog } from './index.js';
describe('templates', () => {
  it('ships the expected catalogue across all categories', () => {
    const ids = listTemplates().map(t => t.id); expect(ids).toEqual(expect.arrayContaining(['static-site', 'node-api', 'fullstack-node', 'addon-auth', 'addon-payments-stripe', 'addon-db-prisma', 'chrome-extension', 'cli-tool', 'telegram-bot']));
    expect(new Set(listTemplates().map(t => t.category))).toEqual(new Set(['frontend', 'backend', 'fullstack', 'database', 'auth', 'payments', 'specialized']));
    expect(catalog()[0]).not.toHaveProperty('packageJson');
  });
  it('base template: creates files + package.json; refuses to overwrite without force', () => {
    const t = getTemplate('node-api')!; const p = planTemplate(t, {}); expect(p.created).toContain('src/app.js'); expect(JSON.parse(p.write['package.json']).scripts.test).toBe('node --test');
    const again = planTemplate(t, { 'src/app.js': 'mine' }); expect(again.skipped).toContain('src/app.js'); expect(again.write['src/app.js']).toBeUndefined();
    expect(planTemplate(t, { 'src/app.js': 'mine' }, { force: true }).overwritten).toContain('src/app.js');
  });
  it('add-on: never overwrites, merges package.json keeping existing scripts and adding deps', () => {
    const t = getTemplate('addon-db-prisma')!; const existing = { 'package.json': JSON.stringify({ name: 'x', scripts: { test: 'vitest', 'db:up': 'mine' }, dependencies: { a: '1' } }), 'prisma/schema.prisma': 'mine', 'src/x.js': '' };
    const p = planTemplate(t, existing, { force: true }); expect(p.skipped).toContain('prisma/schema.prisma'); const pkg = JSON.parse(p.write['package.json']);
    expect(pkg.scripts['db:up']).toBe('mine'); expect(pkg.scripts.test).toBe('vitest'); expect(pkg.scripts['db:migrate']).toBeDefined(); expect(pkg.dependencies).toEqual({ '@prisma/client': '^6.0.0', a: '1' }); expect(pkg.devDependencies.prisma).toBeDefined();
    expect(planTemplate(t, { 'package.json': '{bad' }).skipped.join()).toContain('not valid JSON');
  });
});
