import { describe, it, expect } from 'vitest'; import { runEvals, CASES, oracle, lazy } from './index.js';
describe('eval harness self-test', () => {
  it('the oracle solves every case (judges accept correct work)', async () => { const r = await runEvals({ provider: oracle, model: 'oracle', apiKey: 'k' }); expect(r.results.filter(x => !x.pass).map(x => `${x.id}: ${x.detail}`)).toEqual([]); expect(r.passRate).toBe(1); expect(Object.keys(r.byCategory).sort()).toEqual(['debugging', 'generation', 'modification', 'task-completion']); }, 120000);
  it('a do-nothing model fails every case (judges are not vacuous)', async () => { const r = await runEvals({ provider: lazy, model: 'lazy', apiKey: 'k' }); expect(r.passed).toBe(0); expect(r.total).toBe(CASES.length); }, 120000);
});
