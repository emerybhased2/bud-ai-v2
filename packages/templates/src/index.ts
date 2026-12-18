import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type TemplateCategory = 'frontend' | 'backend' | 'fullstack' | 'database' | 'auth' | 'payments' | 'specialized';
export interface TemplateMeta { id: string; name: string; category: TemplateCategory; addon: boolean; description: string; packageJson?: Record<string, any> }
export interface Template extends TemplateMeta { files: Record<string, string> }

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates');

function readTree(dir: string, base = dir, out: Record<string, string> = {}) {
  for (const e of readdirSync(dir)) { const p = path.join(dir, e); if (statSync(p).isDirectory()) readTree(p, base, out); else out[path.relative(base, p).split(path.sep).join('/')] = readFileSync(p, 'utf8'); }
  return out;
}
let cache: Template[] | null = null;
export function listTemplates(): Template[] {
  if (cache) return cache;
  cache = readdirSync(ROOT).filter(d => existsSync(path.join(ROOT, d, 'template.json'))).sort().map(d => {
    const meta = JSON.parse(readFileSync(path.join(ROOT, d, 'template.json'), 'utf8')) as TemplateMeta; return { ...meta, files: readTree(path.join(ROOT, d, 'files')) };
  });
  return cache;
}
export const getTemplate = (id: string) => listTemplates().find(t => t.id === id);
/** Metadata only (no file bodies) for catalogues and tool descriptions. */
export const catalog = () => listTemplates().map(({ files, packageJson, ...m }) => ({ ...m, files: Object.keys(files).length }));

export interface Plan { write: Record<string, string>; created: string[]; overwritten: string[]; skipped: string[] }
const mergeObj = (a: Record<string, any> = {}, b: Record<string, any> = {}) => ({ ...a, ...b });
/**
 * Compute the file changes for applying a template onto `existing` (path → content).
 * - add-ons never overwrite existing files (they are reported as skipped) and merge package.json (scripts/deps).
 * - base templates refuse to overwrite existing files unless `force`.
 * Existing package.json scripts are kept (so an add-on's "test" does not clobber a working one).
 */
export function planTemplate(t: Template, existing: Record<string, string>, opts: { force?: boolean } = {}): Plan {
  const plan: Plan = { write: {}, created: [], overwritten: [], skipped: [] };
  for (const [p, content] of Object.entries(t.files)) {
    if (p in existing) { if (opts.force && !t.addon) { plan.write[p] = content; plan.overwritten.push(p); } else plan.skipped.push(p); }
    else { plan.write[p] = content; plan.created.push(p); }
  }
  if (t.packageJson) {
    let cur: Record<string, any> = {}; let hadPkg = 'package.json' in existing;
    if (hadPkg) { try { cur = JSON.parse(existing['package.json']); } catch { plan.skipped.push('package.json (existing file is not valid JSON)'); return plan; } }
    const add = t.packageJson;
    const merged: Record<string, any> = hadPkg ? { ...cur } : { name: 'app', version: '0.1.0', private: true, ...add };
    if (hadPkg || true) {
      merged.scripts = hadPkg ? mergeObj(add.scripts, cur.scripts) : mergeObj(merged.scripts, {});
      if (add.dependencies || cur.dependencies) merged.dependencies = mergeObj(add.dependencies, cur.dependencies);
      if (add.devDependencies || cur.devDependencies) merged.devDependencies = mergeObj(add.devDependencies, cur.devDependencies);
      if (!hadPkg && add.type) merged.type = add.type; if (hadPkg && !cur.type && add.type && !t.addon) merged.type = add.type;
    }
    const text = JSON.stringify(merged, null, 2) + '\n';
    if (hadPkg) { if (text.trim() !== existing['package.json'].trim()) { plan.write['package.json'] = text; plan.overwritten.push('package.json (merged)'); } } else { plan.write['package.json'] = text; plan.created.push('package.json'); }
  }
  return plan;
}
