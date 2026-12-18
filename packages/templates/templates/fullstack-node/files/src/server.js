import { createApp } from './app.js';
const port = Number(process.env.PORT ?? 3000);
createApp({ dbFile: process.env.DB_FILE ?? 'data.json' }).listen(port, '0.0.0.0', () => console.log(`listening on ${port}`));
