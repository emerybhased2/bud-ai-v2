# MASTER TODO — "Bloom" (independent Bud.app/Orchids-style AI platform)

Legend: ⬜ Not started · 🔄 In progress · ✅ Completed · ⚠️ Blocked · ❌ Failed

**Current phase:** 8 complete (code); release verification pending live credentials
**Honesty rule:** a task is ✅ only when its acceptance criteria pass. Partial work stays 🔄.

## Phase 1 — Research & architecture
| # | Task | Status | Notes |
|---|------|--------|-------|
| 1 | Document public Bud.app / Orchids features | ⚠️ | `docs/01-research.md`. Orchids public docs used. **No verifiable primary source for Bud.app** (conflicting directory claims), so no Bud-specific parity is claimed; re-verify before claiming. |
| 2 | Product requirements spec | ✅ | `docs/02-prd.md` (v0.1) |
| 3 | Feature-parity matrix | ✅ | `docs/03-parity-matrix.md` (tracks real status per feature) |
| 4 | User journeys | ✅ | `docs/04-user-journeys.md` |
| 5 | System architecture | ✅ | `docs/05-architecture.md` + ADRs |
| 6 | Visual design system | ✅ | `docs/06-design-system.md` (tokens/primitives/rules as implemented; no light theme). ADR 0006: no shadcn/ui by decision. |
| 7 | Permissions / isolation / multi-tenancy design | ✅ | `docs/07-security-model.md` |
| 8 | Repo, docs, milestones | ✅ | this file |

## Phase 2 — Core platform
| 9 | pnpm/Turborepo monorepo | ✅ | pnpm workspaces + turbo.json; `pnpm -r build/test` pass |
| 10 |Next.js frontend | ✅ | Next 15 + React 19 + Tailwind 4 pages for auth, dashboard (onboarding checklist, search/rename/delete), settings, workbench, worker. Hand-rolled primitives (ADR 0006). Structural a11y audit in e2e; no light theme. |
| 11 |Auth (register/login/reset/OAuth) | 🔄 | register/login/logout, scrypt, hashed sessions, reset, email verification (not enforced), **GitHub and Google OAuth (both mock-tested; never run against the real providers)**. No 2FA; SMTP untested live. |
| 12 |Profiles/workspaces/settings | ✅ | profile + preferences, password change, workspace create/rename/members/roles/leave, last-owner protection, settings UI. Tested (API + browser) |
| 13 | Prisma/PostgreSQL schema | ✅ | `packages/db`, migration `init` applied on local PG16; exercised by API tests |
| 14 |Persistence | ✅ | projects, files, checkpoints, conversations/messages (restored after reload + re-attach to active run), runs, usage, audit — all persisted in Postgres |
| 15 |Redis + BullMQ | ✅ | BullMQ queue (`agent-runs`), inline or standalone worker (`dist/worker.js`), Redis-stream event replay, abort/approval via Redis, per-project run lock. Tested incl. browser e2e |
| 16 |Billing/usage/credits | 🔄 | plans, credit metering, free-plan 30-day top-up (tested), Stripe checkout/portal/webhooks (signature+idempotency tested). **Never exercised against real Stripe; no invoices UI.** |

## Phase 3 — Interface
| 17 |Dashboard | ✅ | project list with search, rename, delete (ADMIN+), prompt creation, templates, GitHub import, onboarding checklist. e2e covers rename/delete. |
| 18 |Workbench | ✅ | chat + Monaco + explorer + terminal + static/live preview + checkpoints + approvals, all wired to real backend (browser e2e) |
| 19 | Prompt project creation | ✅ | dashboard prompt → project → agent run auto-starts (e2e verified with mocked LLM) |
| 20 | Monaco | ✅ | @monaco-editor/react editing real project files; ⌘S saves. Loads Monaco from CDN by default — bundle locally for prod/offline |
| 21 |Tabs/search/navigation | ✅ | tabs, dirty markers, ⌘S, filename filter, content search (server-side), create/rename/delete file |
| 22 |xterm.js terminal | ✅ | xterm ⇄ WS (one-time ticket) ⇄ node-pty ⇄ docker exec. **Reattach implemented:** shell survives a dropped connection for 2 min, scrollback replayed, auto-reconnect in UI (tested with a pty shell; docker path shares the code). |
| 23 |Responsive preview | ✅ | static + live preview via capability host; **WebSocket/HMR tunnelled** (tested). Wildcard DNS needed outside localhost. |
| 24 |Streaming/history/checkpoints | ✅ | token streaming, tool indicators, retry/approval notices, stop, history restore, checkpoints create/restore |

## Phase 4 — AI engine
| 25 |Unified provider layer | 🔄 | OpenAI/Anthropic/Gemini chat + tool calling + streaming, unit-tested with mocked HTTP incl. chunk-split SSE. **Not run against live APIs (no keys)**; model list in UI is hard-coded |
| 26 | BYOK encrypted keys | ✅ | AES-256-GCM at rest, hint-only responses, ADMIN-only write, redacted in SSE/errors; tested. (Master key from env; KMS rotation is future work.) |
| 27 |Provider-subscription auth (authorized only) | ⚠️ | Re-confirmed 2026: Anthropic's terms bar using Claude Free/Pro/Max OAuth tokens in third-party apps (reports on later exceptions conflict; not relied on). Added instead: free OpenCode Zen models as provider `opencode` (BYOK key from opencode.ai/auth; dynamic free-model catalogue at GET /catalog/opencode-free; unit/API-tested with mocks, ⚠️ not verified against live Zen: unauthenticated calls from the test host hit OpenCode's free-usage limit). Blocked by design: consumer subscriptions (ChatGPT/Claude plans, Copilot) have no sanctioned third-party OAuth API; faking it would violate ToS. Implemented instead: BYOK for any provider + custom OpenAI-compatible base URL (OpenRouter/LiteLLM/Azure/self-host) with SSRF guard. Revisit if providers publish an OAuth program |
| 28 |Autonomous agent loop | ✅ | plan/act/observe loop with streaming, retries (429/5xx/network), max steps, abort, approvals, history, context compaction. Verified with scripted providers + browser e2e; **quality with real models unevaluated (Task 61)** |
| 29 |Repo inspection/context | ✅ | project map injected in system prompt (tree + manifest/README excerpts), `search_files` regex tool, ranged `read_file`, history compaction |
| 30 |File create/edit/delete/patch | ✅ | write_file, edit_file (unique match), patch_file (atomic multi-edit), delete_file; unit-tested incl. atomicity |
| 31 |Command execution | ✅ | `run_command` + `start_server` in per-project Docker container; dangerous-command approval gate; timeouts/abort/fork-bomb recovery tested. Network: none/internal/egress — **egress path (npm install) not exercised here** |
| 32 |Orchestration/retries/approvals | ✅ | queue + abort + approve/deny (Redis, 5-min timeout → deny) + provider retries + per-project lock. Step-level automatic replanning is left to the model |

## Phases 5–8 (Tasks 33–64): ⬜ all not started
33 generator (✅ `@bloom/templates` catalogue + plan/merge engine, `apply_template` agent tool, API + UI) · 34 frontend gen (✅ static-site) · 35 backend gen (✅ node-api, fullstack-node) · 36 DB gen (✅ addon-db-prisma; ⚠️ structural validation only, client generation needs network) · 37 auth gen (✅ addon-auth: scrypt + signed tokens, tested) · 38 payments gen (✅ addon-payments-stripe: Checkout + webhook verification tested with mocks; ⚠️ not run against live Stripe) · 39 specialized gen (✅ chrome-extension, cli-tool, telegram-bot) · 40 validation (✅ `validateProject`: JSON/JS/HTML/refs/secrets/manifest/prisma + real npm build/test; `validate_project` agent tool; POST /projects/:id/validate; UI Validate/Fix-with-AI. Every template is validated by real tests. ⚠️ dependency installs need egress network) · 41 isolated envs (🔄 per-run Docker containers done; persistent per-project envs not) · 42 containers (🔄 image fixed to node:22-alpine; configurable languages/SDKs not done) · 43 persistent terminals · 44 preview service (🔄 host-proxy done; no HMR/WS proxy) · 45 visual inspection (✅ headless-Chromium inspect/screenshot API, `inspect_preview` agent tool, Preview → Screenshot / Debug-with-AI; tested static + live-in-Docker; ⚠️ agent tool is text-only — no image input to models yet; needs Chromium on the API host: BLOOM_CHROMIUM or /opt/pw-browsers/chromium) · 46 Git (✅ backend + web Git panel, e2e-verified) · 47 ZIP/GitHub sync (✅ backend + UI, e2e-tested vs a local bare repo and mock GitHub API; ⚠️ live GitHub unverified) · 48 deploy (✅ backend: Vercel/Netlify/AWS S3/GCP/self-host bundle tested against mocked APIs; ✅ Deploy panel + Settings→Integrations UI; ⚠️ NO live provider verified, no credentials) · 49 browser agent · 50 skills · 51 integrations · 52 desktop daemon · 53 machine registration · 54 memory · 55 automations · 56 Telegram/SMS · 57 hardening (🔄 Docker limits done; gVisor/seccomp/egress allowlist not) · 58 multi-tenant RBAC · 59 secrets/prompt-injection · 60 audit/approvals · 61 evals · 62 e2e tests · 63 perf/DR · 64 launch

## Phase 7 (Tasks 49–56): AI Worker
49 worker engine (✅ own BullMQ queue, SSE event stream, abort, credits, audit, step cap) · 50 browser (✅ Chromium via SSRF-safe forward proxy, numbered-element snapshots, click/type/select/scroll/screenshot; ⚠️ runs host-side, not in a container: see ADR 0005) · 51 computer-control approvals (✅ `ask`/`auto` autonomy; sensitive typing, risky clicks and submits always gated; machine exec/write + GitHub writes always gated) · 52 machine daemon (✅ `packages/daemon` CLI + server relay, tested end-to-end with the real client; ⚠️ MachineHub is in-memory, so machine tools work only with the worker engine inline in the API process) · 53 skills (✅ trigger-inlined or `use_skill`) · 54 memory (✅ keyword-overlap recall; no embeddings) · 55 automations (✅ cron via BullMQ schedulers, ≥5 min, + webhook triggers; token hashed, payload treated as untrusted) · 56 channels (⚠️ Telegram + Twilio SMS implemented with signature/secret checks, link codes, YES/NO approvals; tested with mocks only, never against live Telegram/Twilio) · UI: `/worker` page (tasks, skills, memory, automations, machines, channels) + e2e ✓

## Phase 8 (Tasks 57–64): Security, QA, release
| # | Task | Status | Notes |
|---|------|--------|-------|
| 57 | Harden execution | ✅ | Docker: non-root, cap-drop ALL, no-new-privileges, read-only rootfs, mem/cpu/pids limits, network none/internal, optional gVisor (`DOCKER_RUNTIME=runsc`; **config only, runsc not available here to verify**), ProcessSandbox refused in production, daemon confinement, security headers. Docker socket = host-root risk is documented (OPERATIONS.md) |
| 58 | Tenant isolation / RBAC | ✅ | `tenancy.test.ts` sweeps ~50 routes as anon/outsider/viewer + secrets-never-returned |
| 59 | Secrets & prompt-injection defences | ✅ | AES-GCM BYOK/integrations, redaction, `guardToolOutput` + notices + system rule. **Detection is heuristic; real protection is approvals/closed network** |
| 60 | Audit, approvals, destructive limits, interrupt | ✅ | audit log, dangerous-command classifier + approval, worker autonomy modes, stop buttons (runs/tasks), machine confirmation |
| 61 | AI coding evals | ✅ | `@bloom/evals`: 6 executable cases, oracle/lazy self-test in CI. **No real-model scores recorded (needs your API key): run `node packages/evals/dist/cli.js --provider … --model …`** |
| 62 | Integration / e2e / compat / generation tests | 🔄 | API integration suites, browser e2e (mock LLM), template generation + validation. **Only Chromium is available here: Firefox/WebKit not run** |
| 63 | Performance, a11y, scale, monitoring, backups, DR | 🔄 | indexes added, `/ready` + `/metrics`, a11y structural audit in e2e, `scripts/backup.sh restore.sh drill.sh` (drill passed locally). **No load test; MachineHub single-instance; no automated contrast audit** |
| 64 | Launch: onboarding, docs, billing, support, deploy pipeline | 🔄 | onboarding checklist, README, OPERATIONS.md, Dockerfiles + prod compose + CI workflow. **Docker images and the CI workflow have not been built/run; nothing deployed; no support desk (docs point to operator contact)** |

## Records
- **Completed (✅):** 9, 12, 13, 14, 15, 18, 19, 20, 21, 22, 23, 24, 26, 28, 29, 30, 31, 32 · **Blocked:** 27 · 🔄 others in phases 1–4
- **Phase 2–4 status:** functionally complete except the 🔄/⚠️ items above (live-provider verification, shadcn/ui, Google OAuth, real Stripe/GitHub/SMTP, gVisor)
- **Phases 1–8:** implemented; remaining ⚠️/🔄 items are things that need live credentials/hosts (OAuth, Stripe, deploy targets, Telegram/Twilio, SMTP), other browsers, load testing, and a real production deployment.
- **Next:** run evals with a real key; verify integrations with real credentials; build/push Docker images; Redis pub/sub MachineHub; Firefox/WebKit CI.
- **Tests:** `pnpm -r test` (unit + API/DB integration); browser e2e: `pnpm --filter @bloom/web build && NODE_PATH=$(npm root -g) node apps/web/e2e/run.mjs` (needs Postgres, API built; LLM is a local mock — no live-provider test yet)
- **Known gaps:** ProcessSandbox is not isolation (terminal/preview disabled with it); node-pty needs a native build (`pnpm approve-builds` / `node-gyp rebuild`); preview has no WS/HMR proxy; one shell per terminal connection
- **Dev setup:** `pg_ctlcluster 16 main start`; `redis-server --daemonize yes`; (docker: see below); DATABASE_URL/MASTER_KEY/REDIS_URL in .env.example; `pnpm --filter @bloom/db migrate`; `SANDBOX_DRIVER=docker pnpm --filter @bloom/api dev`; web: `pnpm --filter @bloom/web dev`
- **Known bugs/limits:** MachineHub in-memory; worker browser host-side; Docker socket exposure; tenancy sweep tolerates 400 (validation) for outsiders on routes that validate before authorizing; injection detection heuristic; SMTP/Stripe/OAuth unverified live.
- **Architectural decisions:** see `docs/adr/`
- **Docker in this container:** dockerd can be started manually: `dockerd --iptables=false --ip-masq=false --bridge=none --storage-driver=vfs &` (then `docker pull node:22-alpine`); Docker tests auto-skip if no daemon. See ADR 0003.
- **Environment findings (this container):** Node 22, pnpm 10, Python 3.13, PostgreSQL 16 + Redis installed locally (usable for tests); **Docker daemon not available** → container sandbox (Tasks 41/42/57) cannot be verified here; no API keys present.
- **Missing credentials / external deps:** OpenAI/Anthropic/Gemini keys, GitHub OAuth app, Vercel/Netlify tokens, Stripe keys, Telegram/Twilio, Sentry DSN.
