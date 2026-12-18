export function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { const [k, v] = a.slice(2).split('='); out.flags[k] = v ?? (argv[i + 1] && !argv[i + 1].startsWith('-') ? argv[++i] : true); }
    else if (a.startsWith('-') && a.length > 1) for (const c of a.slice(1)) out.flags[c] = true;
    else out._.push(a);
  }
  return out;
}
/** Returns { code, stdout, stderr } so it is trivially testable. */
export function run(argv, { version = '0.1.0' } = {}) {
  const { _, flags } = parseArgs(argv);
  if (flags.help || flags.h) return { code: 0, stdout: 'Usage: my-cli <command> [options]\n\nCommands:\n  greet <name> [--shout]   Print a greeting\n\nOptions:\n  -h, --help      Show help\n  -v, --version   Show version\n', stderr: '' };
  if (flags.version || flags.v) return { code: 0, stdout: `${version}\n`, stderr: '' };
  const [cmd, ...rest] = _;
  if (cmd === 'greet') { if (!rest[0]) return { code: 2, stdout: '', stderr: 'greet: missing <name>\n' }; const msg = `Hello, ${rest[0]}!`; return { code: 0, stdout: `${flags.shout ? msg.toUpperCase() : msg}\n`, stderr: '' }; }
  return { code: 2, stdout: '', stderr: cmd ? `unknown command: ${cmd}\n` : 'no command given (try --help)\n' };
}
