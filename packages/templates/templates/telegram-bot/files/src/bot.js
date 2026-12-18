export function createBot({ token, fetchImpl = fetch, commands = {} }) {
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not set');
  const call = async (method, body) => {
    const r = await fetchImpl(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json(); if (!j.ok) throw new Error(`telegram ${method}: ${j.description ?? r.status}`); return j.result;
  };
  const defaults = { '/start': () => 'Hi! Send /help for commands.', '/help': () => 'Commands: ' + Object.keys({ ...defaults, ...commands }).join(' '), '/echo': args => args || 'nothing to echo' };
  async function handle(update) {
    const msg = update.message; if (!msg?.text?.startsWith('/')) return null; // only commands
    const [first, ...rest] = msg.text.trim().split(/\s+/); const name = first.split('@')[0]; const fn = { ...defaults, ...commands }[name];
    const reply = fn ? await fn(rest.join(' '), msg) : "Sorry, I don't know that command. Try /help.";
    await call('sendMessage', { chat_id: msg.chat.id, text: String(reply).slice(0, 4000) }); return reply;
  }
  async function poll(signal, offset = 0) {
    while (!signal?.aborted) {
      const updates = await call('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] });
      for (const u of updates) { offset = u.update_id + 1; await handle(u).catch(e => console.error('handler error:', e.message)); }
    }
  }
  return { call, handle, poll };
}
