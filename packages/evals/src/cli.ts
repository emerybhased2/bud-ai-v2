#!/usr/bin/env node
import { writeFileSync } from 'node:fs'; import { getProvider } from '@bloom/ai'; import { runEvals } from './runner.js'; import { oracle, lazy } from './oracle.js';
const a = process.argv.slice(2); const f = (n: string, d?: string) => { const i = a.indexOf(`--${n}`); return i >= 0 ? a[i + 1] : d; };
const self = a.includes('--selftest');
const provider = self ? oracle : getProvider(f('provider', 'anthropic')!); const model = self ? 'oracle' : f('model')!; const keyEnv = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', opencode: 'OPENCODE_API_KEY' }[f('provider', 'anthropic')!] ?? 'API_KEY';
const apiKey = self ? 'k' : process.env[keyEnv] ?? ''; if (!self && (!model || !apiKey)) { console.error(`usage: eval --provider anthropic|openai|gemini|opencode --model ID   (key from $${keyEnv})   or --selftest`); process.exit(2); }
const rep = await runEvals({ provider, model, apiKey, log: m => console.log(m) }); void lazy;
console.log(`\n${rep.model}: ${rep.passed}/${rep.total} passed (${(rep.passRate * 100).toFixed(0)}%), avg ${rep.avgSteps.toFixed(1)} steps, ${rep.tokens} tokens`); for (const [k, v] of Object.entries(rep.byCategory)) console.log(`  ${k}: ${v.passed}/${v.total}`);
if (f('out')) writeFileSync(f('out')!, JSON.stringify(rep, null, 2)); process.exit(rep.passed === rep.total || !self ? 0 : 1);
