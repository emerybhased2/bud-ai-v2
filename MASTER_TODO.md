# MASTER TODO — "Bloom" (independent Bud.app/Orchids-style AI platform)

Legend: ⬜ Not started · 🔄 In progress · ✅ Completed · ⚠️ Blocked · ❌ Failed

**Current phase:** 1 → 2 (architecture done, monorepo being built)
**Honesty rule:** a task is ✅ only when its acceptance criteria pass. Partial work stays 🔄.

## Phase 1 — Research & architecture
| # | Task | Status | Notes |
|---|------|--------|-------|
| 1 | Document public Bud.app / Orchids features | 🔄 | `docs/01-research.md`. Orchids public docs/marketing found; **no verifiable public source for Bud.app**. Needs re-check of primary sources. |
| 2 | Product requirements spec | 🔄 | `docs/02-prd.md` (v0.1) |
| 3 | Feature-parity matrix | 🔄 | `docs/03-parity-matrix.md` (tracks real status per feature) |
| 4 | User journeys | 🔄 | `docs/04-user-journeys.md` |
| 5 | System architecture | 🔄 | `docs/05-architecture.md` + ADRs |
| 6 | Visual design system | ⬜ | |
| 7 | Permissions / isolation / multi-tenancy design | 🔄 | `docs/07-security-model.md` |
| 8 | Repo, docs, milestones | 🔄 | this file |

## Phase 2 — Core platform
| 9 | pnpm/Turborepo monorepo | ✅ | pnpm workspaces + turbo.json; `pnpm -r build/test` pass |
| 10 | Next.js frontend | 🔄 | `apps/web` (Next 15, React 19, Tailwind 4): login/register, dashboard, workbench. Not yet shadcn/ui; no settings/workspace-management screens |
| 11 | Auth (register/login/reset/OAuth) | 🔄 | register/login/logout/sessions (scrypt, hashed session tokens, rate-limited) tested. **Missing: password reset, OAuth, email verification, web UI** |
| 12 | Profiles/workspaces/settings | 🔄 | workspaces + member roles API done; no settings/UI |
| 13 | Prisma/PostgreSQL schema | ✅ | `packages/db`, migration `init` applied on local PG16; exercised by API tests |
| 14 | Persistence | 🔄 | projects, files, checkpoints, runs, usage, audit persisted. Conversations/messages tables exist but not yet written by API |
| 15 | Redis + BullMQ | ⬜ | |
| 16 | Billing/usage/credits | 🔄 | token usage records + credit decrement + 402 on empty. **No Stripe/plans yet** |

## Phase 3 — Interface
| 17 | Dashboard | 🔄 | project list, prompt box, credits, provider-key setup. No workspace selector/account menu beyond sign-out |
| 18 | Workbench | 🔄 | chat + Monaco + file tree + preview work end-to-end. **No terminal panel** |
| 19 | Prompt project creation | ✅ | dashboard prompt → project → agent run auto-starts (e2e verified with mocked LLM) |
| 20 | Monaco | ✅ | @monaco-editor/react editing real project files; ⌘S saves. Loads Monaco from CDN by default — bundle locally for prod/offline |
| 21 | Tabs/search/navigation | 🔄 | tabs, dirty markers, filename filter. No content search, no create/rename file UI |
| 22 | xterm.js terminal | ⬜ | |
| 23 | Responsive preview | 🔄 | static index.html preview (css/js inlined, sandboxed iframe) with desktop/tablet/mobile. No dev-server previews |
| 24 | Streaming/history/checkpoints | 🔄 | SSE streaming, tool indicators, stop, checkpoints create/restore work. **Conversation history not persisted/reloaded** |

## Phase 4 — AI engine
| 25 | Unified provider layer | 🔄 | `packages/ai`: OpenAI/Anthropic/Gemini chat+tool-calling, unit-tested against mocked HTTP. **Not yet verified against live APIs (no keys); no streaming yet.** |
| 26 | BYOK encrypted keys | ✅ | AES-256-GCM at rest, hint-only responses, ADMIN-only write, redacted in SSE/errors; tested. (Master key from env; KMS rotation is future work.) |
| 27 | Provider-subscription auth (authorized only) | ⬜ | |
| 28 | Autonomous agent loop | 🔄 | `packages/agent`: plan/act/observe loop, tools, max steps, abort. Needs API wiring + persistence. |
| 29 | Repo inspection/context | ⬜ | |
| 30 | File create/edit/delete/patch | 🔄 | tools implemented in agent; no UI/DB yet |
| 31 | Command execution | 🔄 | agent `run_command` runs in DockerSandbox when `SANDBOX_DRIVER=docker` (verified end-to-end through API). Install/test flows with network egress not yet exercised |
| 32 | Orchestration/retries/approvals | 🔄 | abort endpoint + max steps + dangerous commands denied by default over API. **No approval UI/flow, no retries yet** |

## Phases 5–8 (Tasks 33–64): ⬜ all not started
33 generator · 34 frontend gen · 35 backend gen · 36 DB gen · 37 auth gen · 38 payments gen · 39 specialized gen · 40 validation · 41 isolated envs (🔄 per-run Docker containers done; persistent per-project envs not) · 42 containers (🔄 image fixed to node:22-alpine; configurable languages/SDKs not done) · 43 persistent terminals · 44 preview service · 45 visual inspection · 46 Git · 47 ZIP/GitHub sync · 48 deploy · 49 browser agent · 50 skills · 51 integrations · 52 desktop daemon · 53 machine registration · 54 memory · 55 automations · 56 Telegram/SMS · 57 hardening (🔄 Docker limits done; gVisor/seccomp/egress allowlist not) · 58 multi-tenant RBAC · 59 secrets/prompt-injection · 60 audit/approvals · 61 evals · 62 e2e tests · 63 perf/DR · 64 launch

## Records
- **Completed:** Tasks 9, 13, 19, 20, 26 (41/42/57 partially — see Phase 5–8 line)
- **Next:** persist conversations, ZIP export, approvals flow (32), BullMQ (15), Docker sandbox driver + terminal (22/41/43)
- **Tests:** `pnpm -r test` (unit + API/DB integration); browser e2e: `pnpm --filter @bloom/web build && NODE_PATH=$(npm root -g) node apps/web/e2e/run.mjs` (needs Postgres, API built; LLM is a local mock — no live-provider test yet)
- **Known gaps:** runs execute inline in the API request (no queue); ProcessSandbox is not isolation; no password reset/OAuth; SSE only (no WebSocket terminal yet)
- **Dev setup:** `pg_ctlcluster 16 main start`; DATABASE_URL in .env.example; `pnpm --filter @bloom/db migrate`; `MASTER_KEY=... pnpm --filter @bloom/api dev`
- **Known bugs:** none yet
- **Architectural decisions:** see `docs/adr/`
- **Docker in this container:** dockerd can be started manually: `dockerd --iptables=false --ip-masq=false --bridge=none --storage-driver=vfs &` (then `docker pull node:22-alpine`); Docker tests auto-skip if no daemon. See ADR 0003.
- **Environment findings (this container):** Node 22, pnpm 10, Python 3.13, PostgreSQL 16 + Redis installed locally (usable for tests); **Docker daemon not available** → container sandbox (Tasks 41/42/57) cannot be verified here; no API keys present.
- **Missing credentials / external deps:** OpenAI/Anthropic/Gemini keys, GitHub OAuth app, Vercel/Netlify tokens, Stripe keys, Telegram/Twilio, Sentry DSN.
