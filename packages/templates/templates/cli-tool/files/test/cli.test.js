import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseArgs, run } from '../src/cli.js';
test('parseArgs', () => { assert.deepEqual(parseArgs(['greet', 'bob', '--shout', '-xy', '--n=3']), { _: ['greet', 'bob'], flags: { shout: true, x: true, y: true, n: '3' } }); });
test('commands and exit codes', () => {
  assert.equal(run(['greet', 'ann']).stdout, 'Hello, ann!\n'); assert.equal(run(['greet', 'ann', '--shout']).stdout, 'HELLO, ANN!\n');
  assert.equal(run(['greet']).code, 2); assert.equal(run(['nope']).code, 2); assert.equal(run([]).code, 2); assert.match(run(['--help']).stdout, /Usage/); assert.equal(run(['-v']).stdout, '0.1.0\n');
});
