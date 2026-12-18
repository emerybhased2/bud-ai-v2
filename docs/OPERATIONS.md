# Operations guide

## Deploy (single host)
1. Provision a Linux host with Docker. Point DNS for the web app, the API, and a wildcard `*.preview.example.com` at it; terminate TLS in front (Caddy/nginx/Cloudflare). WebSocket upgrade must be allowed on the API host.
2. Create `.env` (never commit it): `POSTGRES_PASSWORD`, `MASTER_KEY` (`openssl rand -hex 32` — **back it up separately; losing it makes stored provider keys/integrations unrecoverable**), `WEB_ORIGIN`, `API_ORIGIN`, `PREVIEW_DOMAIN`, optionally `STRIPE_*`, `SMTP_URL`, `METRICS_TOKEN`.
3. `docker compose -f docker-compose.prod.yml up -d --build`. The API container runs `prisma migrate deploy` on start.
4. The API mounts the host Docker socket to create project sandboxes. **That is root-equivalent on the host.** For multi-tenant production, run sandboxes on a separate Docker host (`DOCKER_HOST=ssh://…`/TCP+TLS) and use gVisor (`DOCKER_RUNTIME=runsc`).

## Render (render.yaml)
`render.yaml` defines Postgres, a Key Value (Redis) instance, `bloom-api` (Docker, 20 GB disk, exactly one instance) and `bloom-web` (Docker). **Untested: never deployed.** Render containers have no Docker socket, so the API needs `DOCKER_HOST` pointing at a separate Docker host you run (TLS TCP or SSH); without it the API won't start in production. Fill the `sync: false` variables in the dashboard on first deploy (`NEXT_PUBLIC_API_WS` and `API_URL` are baked in at build time, so set both before the first build and rebuild if they change). Wildcard preview DNS/TLS is your responsibility. Never use the `process` sandbox driver to get around the missing socket.

## Configuration reference
`DATABASE_URL`, `REDIS_URL`, `MASTER_KEY` (required) · `PORT`, `HOST` · `SANDBOX_DRIVER=docker` (the `process` driver is dev-only and refused in production unless `ALLOW_INSECURE_SANDBOX=1`) · `SANDBOX_NETWORK=none|internal|egress` · `SANDBOX_IMAGE` · `DOCKER_RUNTIME` · `WORKSPACES_DIR`, `GIT_ROOT` · `PREVIEW_DOMAIN` · `WEB_ORIGIN`, `API_ORIGIN` · `INLINE_WORKER=0` to run the queue worker as a separate process (`node apps/api/dist/worker.js`; note machine tools need the inline worker) · `GITHUB_CLIENT_ID/SECRET` · `GOOGLE_CLIENT_ID/SECRET` · `STRIPE_*` · `SMTP_URL`, `MAIL_FROM` · `METRICS_TOKEN` · `BLOOM_CHROMIUM`.

## Monitoring
- `GET /health` liveness; `GET /ready` checks Postgres + Redis (503 when degraded) — wire to your orchestrator.
- `GET /metrics` Prometheus text (request counts/latency by route, queue depth). In production it's hidden unless `METRICS_TOKEN` is set; scrape with `Authorization: Bearer $METRICS_TOKEN`.
- Suggested alerts: `/ready` failing 2 min; `bloom_queue_jobs{state="failed"}` growing; 5xx rate; disk usage of `bloomdata`.
- Audit trail: Settings → Audit log (workspace-scoped), also in the `AuditLog` table.

## Backups and disaster recovery
- `scripts/backup.sh [outdir] [keep-days]` — `pg_dump` (custom format, verified readable) + archive of `/var/lib/bloom` (workspaces + git). Run daily from cron/systemd; encrypt and copy off-host.
- `scripts/restore.sh db.dump [files.tar.gz]` — refuses a non-empty database unless `FORCE=1`.
- `scripts/drill.sh` — backs up, restores into a scratch DB and compares row counts. **Run it monthly.** Last local run is recorded in `MASTER_TODO.md`.
- RPO = backup interval; RTO ≈ restore time + image pull. Redis holds only queues/ephemeral run streams (AOF is enabled); losing it aborts in-flight runs but not data.

## Security checklist
- [ ] `MASTER_KEY` unique, 32+ random bytes, stored in a secret manager and backed up
- [ ] TLS everywhere; `NODE_ENV=production` (HSTS header)
- [ ] Sandboxes on a dedicated host with gVisor; `SANDBOX_NETWORK=internal` or `none`
- [ ] Postgres/Redis not exposed publicly
- [ ] `METRICS_TOKEN` set or `/metrics` blocked at the proxy
- [ ] Stripe webhook secret configured; SMTP configured (password reset/verification)
- [ ] Rate limits reviewed behind your proxy (`X-Forwarded-For` trust)
- [ ] Run `node packages/evals/dist/cli.js --selftest` and `pnpm -r test` in CI (`.github/workflows/ci.yml`)

## Known limits
See `MASTER_TODO.md` ("Known bugs / limits") — notably: Worker browser runs on the API host (not containerised); `MachineHub` is single-instance; live-service integrations unverified.
