# ADR 0004: Preview inspection runs a host-side browser with a closed network

**Status:** accepted. **Task:** 45.

The API renders the project's preview in headless Chromium (Playwright) and reports status, title, visible text,
console/JS errors, failed requests, broken images and overflow, plus an optional PNG. The agent gets the same data
as a text tool (`inspect_preview`) so it can verify and debug its own UI work.

**Risk:** this executes untrusted project JavaScript in a browser on the API host, unlike the sandboxed build/run paths.

**Mitigations (all covered by `inspect.test.ts`, including a loopback canary server that must see zero hits):**
1. Every request is intercepted: static mode serves a synthetic origin from project files; live mode allows only the
   project container's `ip:port`. All else is aborted and reported as "blocked".
2. WebSockets are closed; service workers, downloads and permissions are disabled.
3. Chromium is launched with an unroutable proxy and `<-loopback>`, so anything escaping interception (including
   `127.0.0.1`) fails to connect.
4. Fresh browser + context per inspection, hard timeouts, max 2 concurrent inspections, MEMBER role required, audited.
5. `--no-sandbox` is added only when running as root (typical container deployments); run the API as non-root, or in a
   container, in production.

**Limits:** a Chromium zero-day could still escape; for stronger isolation run inspection in a dedicated worker/container
(future work, Task 57). The agent receives text only because `@bloom/ai` has no image input yet.
