# Bloom

An independent, self-hostable AI full-stack coding platform in the style of Bud.app / Orchids: describe an app, watch an agent build it in an isolated sandbox, edit it in a real editor, preview it live, push it to GitHub and deploy it. It also includes an **AI Worker** that browses the web (and, with your approval, works on your own computer).

> Status and honest limits are tracked in [`MASTER_TODO.md`](MASTER_TODO.md). Integrations with third parties (GitHub, Stripe, Vercel, Netlify, AWS, GCP, Telegram, Twilio, SMTP) are implemented and tested against mocks; they have **not** been run against the live services from this repo's CI. You must supply credentials and verify them in your environment.

## What's inside
| Area | Where |
|---|---|
| API (Fastify, Prisma, BullMQ) | `apps/api` |
| Web app (Next.js 15, Monaco, xterm) | `apps/web` |
| Agent loop, tools, validation | `packages/agent` |
| Provider adapters (Anthropic, OpenAI, Gemini, OpenCode Zen free models) | `packages/ai` |
| Docker sandbox (non-root, no caps, read-only rootfs, cgroup limits, no network by default) | `packages/sandbox` |
| Project templates & add-ons | `packages/templates` |
| Desktop daemon for the AI Worker | `packages/daemon` |
| AI-coding evaluations | `packages/evals` |

## Quick start (development)
```bash
cp .env.example .env            # set MASTER_KEY (openssl rand -hex 32)
docker compose up -d            # postgres + redis
pnpm install
pnpm --filter @bloom/db exec prisma migrate deploy
pnpm -r build
pnpm --filter @bloom/api start  # :4000   (SANDBOX_DRIVER=docker needs a running Docker daemon + node:22-alpine)
pnpm --filter @bloom/web dev    # :3000
```
Register in the web app, add an AI provider key under **Settings → AI providers** (or pick a free OpenCode model), and create a project.

## Tests
```bash
pnpm -r test                                   # unit + API integration (needs postgres + redis; docker-only tests skip without dockerd)
node apps/web/e2e/run.mjs                      # full browser e2e (needs docker, built API+web)
node packages/evals/dist/cli.js --selftest     # eval harness validity (no model calls)
node packages/evals/dist/cli.js --provider anthropic --model <id> --out report.json   # real model eval (uses your key)
```

## Production
See [`docs/OPERATIONS.md`](docs/OPERATIONS.md): `docker-compose.prod.yml`, environment variables, backups and restore drills, monitoring (`/ready`, `/metrics`), and the security checklist. The security model is in [`docs/07-security-model.md`](docs/07-security-model.md) and the ADRs in `docs/adr/`.

## Using the desktop daemon
In the web app open **AI Worker → Machines → Generate pairing code**, then on your computer:
```bash
bloom-daemon pair --server https://your-api --code ABCD-EFGH --root ~/projects/my-app
bloom-daemon run          # asks before every file write / command; --read-only to forbid them
```
