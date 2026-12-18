import { mkdtempSync, rmSync } from 'node:fs'; import { tmpdir } from 'node:os'; import path from 'node:path';
import { ProcessSandbox } from '@bloom/sandbox'; import { runAgent } from '@bloom/agent'; import type { Provider } from '@bloom/ai';
import { CASES, type EvalCase } from './cases.js';

export interface CaseResult { id: string; category: string; pass: boolean; detail: string; steps: number; reason: string; inputTokens: number; outputTokens: number; ms: number; }
export interface Report { model: string; total: number; passed: number; passRate: number; byCategory: Record<string, { passed: number; total: number }>; avgSteps: number; tokens: number; results: CaseResult[]; }

/** WARNING: runs model-written code with ProcessSandbox (host process). Run evals in a throwaway container / CI job, never on a machine with secrets. */
export async function runEvals(o: { provider: Provider; model: string; apiKey: string; cases?: EvalCase[]; maxSteps?: number; log?: (m: string) => void }): Promise<Report> {
  const results: CaseResult[] = [];
  for (const c of o.cases ?? CASES) {
    const dir = mkdtempSync(path.join(tmpdir(), 'eval-')); const t0 = Date.now(); let inT = 0, outT = 0;
    try {
      const sb = await new ProcessSandbox(dir).init(); for (const [f, s] of Object.entries(c.seed ?? {})) await sb.writeFile(f, s);
      const r = await runAgent(c.prompt, { provider: o.provider, model: o.model, callOpts: { apiKey: o.apiKey }, sandbox: sb, maxSteps: o.maxSteps ?? 15, onEvent: (e: any) => { if (e.type === 'usage') { inT += e.inputTokens; outT += e.outputTokens; } } } as any);
      const v = await c.check(sb).catch(e => ({ pass: false, detail: `check crashed: ${e.message}` }));
      results.push({ id: c.id, category: c.category, pass: v.pass, detail: v.detail, steps: r.steps, reason: r.reason, inputTokens: inT, outputTokens: outT, ms: Date.now() - t0 }); o.log?.(`${v.pass ? 'PASS' : 'FAIL'} ${c.id} (${r.steps} steps) ${v.pass ? '' : v.detail}`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  const byCategory: Report['byCategory'] = {}; for (const r of results) { const b = (byCategory[r.category] ??= { passed: 0, total: 0 }); b.total++; if (r.pass) b.passed++; }
  const passed = results.filter(r => r.pass).length;
  return { model: o.model, total: results.length, passed, passRate: results.length ? passed / results.length : 0, byCategory, avgSteps: results.reduce((a, r) => a + r.steps, 0) / (results.length || 1), tokens: results.reduce((a, r) => a + r.inputTokens + r.outputTokens, 0), results };
}
