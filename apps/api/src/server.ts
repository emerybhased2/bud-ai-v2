import { buildApp } from './app.js';
const masterKey = process.env.MASTER_KEY;
if (!masterKey || masterKey.length < 16) { console.error('MASTER_KEY (>=16 chars) is required'); process.exit(1); }
const app = await buildApp({ masterKey, logger: true, inlineWorker: process.env.INLINE_WORKER !== '0' });
await app.listen({ port: Number(process.env.PORT ?? 4000), host: process.env.HOST ?? '0.0.0.0' });
