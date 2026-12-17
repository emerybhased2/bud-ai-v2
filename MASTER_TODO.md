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
| 10 | Next.js frontend | ⬜ | |
| 11 | Auth (register/login/reset/OAuth) | 🔄 | register/login/logout/sessions (scrypt, hashed session tokens, rate-limited) tested. **Missing: password reset, OAuth, email verification, web UI** |
| 12 | Profiles/workspaces/settings | 🔄 | workspaces + member roles API done; no settings/UI |
| 13 | Prisma/PostgreSQL schema | ✅ | `packages/db`, migration `init` applied on local PG16; exercised by API tests |
| 14 | Persistence | 🔄 | projects, files, checkpoints, runs, usage, audit persisted. Conversations/messages tables exist but not yet written by API |
| 15 | Redis + BullMQ | ⬜ | |
| 16 | Billing/usage/credits | 🔄 | token usage records + credit decrement + 402 on empty. **No Stripe/plans yet** |

## Phase 3 — Interface
| 17 | Dashboard | ⬜ | |
| 18 | Workbench | ⬜ | |
| 19 | Prompt project creation | ⬜ | |
| 20 | Monaco | ⬜ | |
| 21 | Tabs/search/navigation | ⬜ | |
| 22 | xterm.js terminal | ⬜ | |
| 23 | Responsive preview | ⬜ | |
| 24 | Streaming/history/checkpoints | ⬜ | |

## Phase 4 — AI engine
| 25 | Unified provider layer | 🔄 | `packages/ai`: OpenAI/Anthropic/Gemini chat+tool-calling, unit-tested against mocked HTTP. **Not yet verified against live APIs (no keys); no streaming yet.** |
| 26 | BYOK encrypted keys | ✅ | AES-256-GCM at rest, hint-only responses, ADMIN-only write, redacted in SSE/errors; tested. (Master key from env; KMS rotation is future work.) |
| 27 | Provider-subscription auth (authorized only) | ⬜ | |
| 28 | Autonomous agent loop | 🔄 | `packages/agent`: plan/act/observe loop, tools, max steps, abort. Needs API wiring + persistence. |
| 29 | Repo inspection/context | ⬜ | |
| 30 | File create/edit/delete/patch | 🔄 | tools implemented in agent; no UI/DB yet |
| 31 | Command execution | 🔄 | `packages/sandbox` ProcessSandbox (dev only, NOT isolation); Docker driver pending (no daemon here) |
| 32 | Orchestration/retries/approvals | 🔄 | abort endpoint + max steps + dangerous commands denied by default over API. **No approval UI/flow, no retries yet** |

## Phases 5–8 (Tasks 33–64): ⬜ all not started
33 generator · 34 frontend gen · 35 backend gen · 36 DB gen · 37 auth gen · 38 payments gen · 39 specialized gen · 40 validation · 41 isolated envs · 42 containers · 43 persistent terminals · 44 preview service · 45 visual inspection · 46 Git · 47 ZIP/GitHub sync · 48 deploy · 49 browser agent · 50 skills · 51 integrations · 52 desktop daemon · 53 machine registration · 54 memory · 55 automations · 56 Telegram/SMS · 57 hardening · 58 multi-tenant RBAC · 59 secrets/prompt-injection · 60 audit/approvals · 61 evals · 62 e2e tests · 63 perf/DR · 64 launch

## Records
- **Completed:** Tasks 9, 13, 26
- **Next:** Next.js web app (Tasks 10/17/18/20/22): login, dashboard, workbench with Monaco + chat over SSE; then BullMQ (15), approvals (32), Docker sandbox driver (41)
- **Known gaps:** runs execute inline in the API request (no queue); ProcessSandbox is not isolation; no password reset/OAuth; SSE only (no WebSocket terminal yet)
- **Dev setup:** `pg_ctlcluster 16 main start`; DATABASE_URL in .env.example; `pnpm --filter @bloom/db migrate`; `MASTER_KEY=... pnpm --filter @bloom/api dev`
- **Known bugs:** none yet
- **Architectural decisions:** see `docs/adr/`
- **Environment findings (this container):** Node 22, pnpm 10, Python 3.13, PostgreSQL 16 + Redis installed locally (usable for tests); **Docker daemon not available** → container sandbox (Tasks 41/42/57) cannot be verified here; no API keys present.
- **Missing credentials / external deps:** OpenAI/Anthropic/Gemini keys, GitHub OAuth app, Vercel/Netlify tokens, Stripe keys, Telegram/Twilio, Sentry DSN.
