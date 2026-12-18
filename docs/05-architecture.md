# 05 — Architecture
```
Browser ──HTTPS──> Next.js (apps/web) ──/api rewrite──> Fastify API (apps/api)
                                                          ├─ Postgres (Prisma)         users, workspaces, projects, files, runs, audit, worker data
                                                          ├─ Redis                     BullMQ queues, event streams (SSE replay), approvals, abort flags, pairing codes
                                                          ├─ Run worker (BullMQ)       @bloom/agent loop ──> @bloom/ai providers
                                                          │     └─ DockerSandbox       per-project container: non-root, caps dropped, read-only rootfs, cgroup limits, no network by default
                                                          ├─ Worker engine (BullMQ)    browser (SSRF-safe proxy), skills, memory, automations, channels
                                                          ├─ Preview proxy             <token>.<PREVIEW_DOMAIN> → container (HTTP + WS upgrade)
                                                          └─ MachineHub (WebSocket)    ⇄ bloom-daemon on a user's computer (outbound-only)
```
**Packages:** `ai` (provider adapters) · `agent` (loop, tools, guard, validation) · `sandbox` (Process/Docker drivers, command classifier, redaction) · `templates` · `daemon` · `evals` · `db`.

**Key flows**
- *Run:* POST /projects/:id/runs → BullMQ job → worker opens workspace (DB files → container) → agent loop emits events to a Redis stream → SSE to the browser (replayable by `Last-Event-ID`) → files synced back to Postgres.
- *Approval:* agent pauses on a dangerous command → `approval_required` event → client POSTs the decision → Redis list (BLPOP) unblocks the loop; timeout = deny.
- *Isolation:* every project has an isolated container; the host filesystem is never mounted besides the project's workspace dir.

**Decisions:** `docs/adr/` (Fastify, Docker sandbox, preview inspection, worker security). **Known limits:** MachineHub in-memory (single API instance); Worker browser host-side; Redis loss aborts in-flight runs.
