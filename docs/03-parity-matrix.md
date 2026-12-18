# 03 — Feature parity matrix (actual status)
Reference product: Orchids public docs (see 01). "Bud.app" is unverified, so no Bud-specific parity is claimed.

| Feature | Area | Status | Evidence |
|---|---|---|---|
| Prompt→project | Builder | ✅ | e2e (mock LLM) |
| Agent file edit/run/serve | Builder | ✅ | agent tests, docker workspace test, e2e |
| Monaco / xterm / live preview (+HMR WS) | Builder | ✅ | e2e, preview-ws test, terminal-reattach test |
| Visual inspection (headless Chromium) | Builder | ✅ | inspect tests |
| Checkpoints | Builder | ✅ | e2e |
| Templates & validation | Builder | ✅ | generators tests, e2e |
| GitHub sync / PR / import | Builder | ⚠️ | implemented, mock-tested only |
| Deploy (Vercel/Netlify/S3/GCS/self-host) | Builder | ⚠️ | implemented, mock-tested; self-host bundle real |
| BYOK + free OpenCode models | Builder | ⚠️ | BYOK tested with mocks; OpenCode free tier rate-limited unauthenticated |
| Provider-subscription login | Builder | ❌ by design | provider terms |
| Teams / roles / tenancy | Platform | ✅ | tenancy sweep |
| Billing (Stripe) | Platform | ⚠️ | signature/idempotency tested; no live Stripe |
| Browser agent | Worker | ✅ | SSRF-safe, approval-gated; host-side (see ADR 0005) |
| Skills / memory / automations | Worker | ✅ | worker tests, e2e |
| Desktop daemon | Worker | ✅ | real daemon↔API test |
| Telegram / SMS | Worker | ⚠️ | mock-tested only |
| Evals | Quality | ✅ | oracle/lazy self-test; real-model runs need your key |
