import { createBot } from './bot.js';
const bot = createBot({ token: process.env.TELEGRAM_BOT_TOKEN });
const ac = new AbortController(); process.on('SIGINT', () => ac.abort()); process.on('SIGTERM', () => ac.abort());
bot.poll(ac.signal).catch(e => { console.error(e); process.exit(1); });
