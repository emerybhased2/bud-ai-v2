import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBot } from '../src/bot.js';
function mock() { const calls = []; const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 }); }; return { calls, fetchImpl }; }
const upd = text => ({ update_id: 1, message: { text, chat: { id: 42 } } });
test('routes commands and replies to the chat', async () => {
  const { calls, fetchImpl } = mock(); const bot = createBot({ token: 'T', fetchImpl, commands: { '/ping': () => 'pong' } });
  await bot.handle(upd('/ping')); await bot.handle(upd('/echo hello world')); await bot.handle(upd('/start@MyBot')); await bot.handle(upd('whatever'));
  assert.deepEqual(calls.map(c => c.body.text).slice(0, 3), ['pong', 'hello world', 'Hi! Send /help for commands.']); assert.equal(calls[0].url, 'https://api.telegram.org/botT/sendMessage'); assert.equal(calls[0].body.chat_id, 42); assert.equal(calls.length, 3); // plain text is ignored
});
test('requires a token', () => assert.throws(() => createBot({}), /TELEGRAM_BOT_TOKEN/));
