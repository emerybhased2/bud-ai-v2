# 05 — Architecture
```
apps/web (Next.js) ─HTTP/SSE/WS─> apps/api (Fastify) ─> Postgres (Prisma) / Redis+BullMQ / S3
                                      │
                                      ├─ packages/ai      provider abstraction (OpenAI, Anthropic, Gemini)
                                      ├─ packages/agent   agent loop + tools (fs, shell, ...)
                                      └─ packages/sandbox execution backends: Docker (prod) | local-restricted (dev only)
apps/daemon (Tauri/Node) ── WSS ──> api (device registry)
```
Execution is behind a `SandboxDriver` interface. Production driver = Docker/gVisor; the dev "process" driver is workdir-confined, env-scrubbed and explicitly NOT a security boundary.
See ADRs.
