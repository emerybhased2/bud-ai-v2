# Deploying the API on a VPS (recommended)

The API must share a machine with Docker. This layout was verified locally in one respect: the API image, run non-root with the host Docker socket, the same-path workspace mount and `--group-add <docker gid>`, created a sibling sandbox container and ran `npm test` in it. The full compose file, TLS and DNS steps below have **not** been run end to end.

## 1. Provision
- Ubuntu 22.04/24.04, 2+ vCPU, 4+ GB RAM, 40+ GB disk (sandboxes use 1 GB RAM each by default). Use a dedicated machine: the Docker socket is root-equivalent.
- DNS: `app.example.com` (web, or the Render URL), `api.example.com` → the VPS, and `*.preview.example.com` → the VPS.
- Firewall: allow 22, 80, 443 only. Postgres, Redis and the compose-published ports stay bound to 127.0.0.1.

## 2. Install Docker and prepare the data directory
```bash
curl -fsSL https://get.docker.com | sh
sudo install -d -o 10001 -g 10001 /var/lib/bloom       # same path on host and in the API container (required)
sudo docker pull node:22-alpine                        # the sandbox image
getent group docker | cut -d: -f3                       # note this number: DOCKER_GID
```

## 3. Configure
```bash
git clone <your repo> bloom && cd bloom && git checkout <branch>
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
MASTER_KEY=$(openssl rand -hex 32)
METRICS_TOKEN=$(openssl rand -hex 24)
DOCKER_GID=<number from above>
WEB_ORIGIN=https://app.example.com
API_ORIGIN=https://api.example.com
PREVIEW_DOMAIN=preview.example.com
# optional: STRIPE_*, SMTP_URL, MAIL_FROM, GITHUB_CLIENT_ID/SECRET, GOOGLE_CLIENT_ID/SECRET
EOF
chmod 600 .env
```
**Back up `MASTER_KEY` somewhere other than this server.** Without it, stored provider keys and integrations cannot be decrypted.

## 4. Start
```bash
sudo docker compose -f docker-compose.prod.yml --env-file .env up -d --build
curl -s localhost:4000/ready        # {"ok":true,"checks":{"postgres":true,"redis":true}}
```
The compose file also builds and serves the web app on 127.0.0.1:3000; skip it if you use Render for the front end (`docker compose … up -d postgres redis api`). If you use compose for the web app, set `API_URL` and `NEXT_PUBLIC_API_WS` in `.env` **before** building (they are baked in).

## 5. TLS and routing (Caddy example)
Install Caddy and proxy `api.example.com` → `127.0.0.1:4000` (WebSocket upgrades pass through automatically). Preview hosts need a **wildcard certificate**, which requires the DNS-challenge build of Caddy for your DNS provider:
```
api.example.com { reverse_proxy 127.0.0.1:4000 }
*.preview.example.com { tls { dns <provider> <token> }  reverse_proxy 127.0.0.1:4000 }
```
Terminal and preview WebSockets go browser → API directly, so `NEXT_PUBLIC_API_WS` must be `wss://api.example.com`.

## 6. Front end
Either run the web container behind Caddy (`app.example.com` → 127.0.0.1:3000), or deploy `render.yaml` on Render with `API_URL=https://api.example.com` and `NEXT_PUBLIC_API_WS=wss://api.example.com`. Then set `WEB_ORIGIN` on the API to the final web URL (CORS and OAuth redirects) and restart it.

## 7. Operate
- Backups: `sudo crontab -e` → `0 3 * * * cd /home/you/bloom && DATABASE_URL=… BLOOM_DATA=/var/lib/bloom scripts/backup.sh /var/backups/bloom 14` (needs `postgresql-client`; the DB port is not published, so run it through `docker compose exec postgres` or publish it on 127.0.0.1). Copy backups off the machine; run `scripts/drill.sh` monthly.
- Monitoring: `/ready` for uptime checks; `/metrics` with `Authorization: Bearer $METRICS_TOKEN`.
- Updates: `git pull && docker compose -f docker-compose.prod.yml --env-file .env up -d --build` (migrations run on API start). Take a backup first.
- Smoke test after deploy: register, add a provider key (or pick a free OpenCode model), create a project from the "Node REST API" template, press **Validate** (runs inside a sandbox container), open the terminal, start a dev server and open the preview link.

## Known gaps
- Wildcard TLS/DNS, OAuth, Stripe and SMTP are unverified on a real host.
- One API instance only (the machine relay is in-memory).
- The AI Worker's Chromium runs inside the API container as a non-root user; if Chromium refuses to start there (user-namespace restrictions), check the container logs. Not verified in the image.
