#!/usr/bin/env node
import { promises as fs } from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import readline from 'node:readline/promises';
import { pair, connect } from './client.js';
const CONF = path.join(os.homedir(), '.bloom-daemon.json'); const args = process.argv.slice(2); const cmd = args[0];
const flag = (n: string) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : undefined; }; const has = (n: string) => args.includes(`--${n}`);
async function safeRoot(r: string) { const abs = await fs.realpath(path.resolve(r)); if (abs === path.parse(abs).root || abs === os.homedir()) throw new Error('refusing to share a filesystem root or your whole home folder: choose a project folder'); return abs; }
async function main() {
  if (cmd === 'pair') { const server = flag('server'), code = flag('code'); if (!server || !code || !flag('root')) throw new Error('usage: bloom-daemon pair --server URL --code CODE --root FOLDER [--name NAME]');
    const root = await safeRoot(flag('root')!); const r = await pair(server, code, flag('name') ?? os.hostname(), root); await fs.writeFile(CONF, JSON.stringify({ server, token: r.token, machineId: r.machineId, root }), { mode: 0o600 }); console.log(`Paired. Run: bloom-daemon run`); }
  else if (cmd === 'run') { const c = JSON.parse(await fs.readFile(CONF, 'utf8').catch(() => { throw new Error('not paired yet: run `bloom-daemon pair` first'); }));
    const rl = has('yes') ? null : readline.createInterface({ input: process.stdin, output: process.stdout });
    const confirm = rl ? async (what: string) => /^y/i.test(await rl.question(`Allow ${what}? [y/N] `)) : undefined;
    console.log(`Serving ${c.root} (${has('read-only') ? 'read-only' : 'read/write'}${rl ? ', asking before every write/command' : ', no local prompts'})`);
    connect(c.server, c.token, { root: await safeRoot(c.root), readOnly: has('read-only'), confirm, allowDangerous: false }, m => console.log(`[bloom] ${m}`)); }
  else if (cmd === 'forget') { await fs.rm(CONF, { force: true }); console.log('Forgot this pairing (revoke the machine in the web app too).'); }
  else console.log('bloom-daemon pair|run|forget\n  pair   --server URL --code CODE --root FOLDER [--name NAME]\n  run    [--read-only] [--yes]   (asks before each write/command unless --yes)\n  forget');
}
main().catch(e => { console.error(e.message); process.exit(1); });
