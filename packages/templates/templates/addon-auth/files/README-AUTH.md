# Auth module
```js
import { createAuth, memoryStore } from './src/auth.js';
const auth = createAuth({ store: memoryStore(), secret: process.env.AUTH_SECRET }); // AUTH_SECRET: 32+ random chars
// POST /register -> auth.register(body.email, body.password); POST /login -> auth.login(...); protected route -> auth.authenticate(req)
```
Replace `memoryStore()` with a database-backed store (`findByEmail`, `create`). Never log passwords or tokens. Serve over HTTPS.
