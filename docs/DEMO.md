# Quick demo (no VPS, no domain)

Two ways to try Bloom end to end. Neither is production. Neither was run on a real machine by me; the pieces (images, API-in-container with a sibling sandbox) were verified separately.

## A. Everything on your own computer (simplest)
Needs Docker (Desktop on Mac/Windows works) and git. The preview feature needs wildcard hosts; `*.localhost` resolves to your machine in modern browsers.
```bash
git clone https://github.com/emerybhased2/bud-ai-v2 && cd bud-ai-v2
docker pull node:22-alpine
sudo mkdir -p /var/lib/bloom && sudo chown 10001:10001 /var/lib/bloom
cat > .env <<EOF
POSTGRES_PASSWORD=demo-password
MASTER_KEY=$(openssl rand -hex 32)
DOCKER_GID=$(getent group docker | cut -d: -f3)
WEB_ORIGIN=http://localhost:3000
API_ORIGIN=http://localhost:4000
PREVIEW_DOMAIN=localhost:4000
API_URL=http://api:4000
NEXT_PUBLIC_API_WS=ws://localhost:4000
EOF
docker compose -f docker-compose.prod.yml --env-file .env up -d --build
```
Open http://localhost:3000. Values: `API_URL=http://api:4000` (the web container reaches the API by its compose name), `NEXT_PUBLIC_API_WS=ws://localhost:4000` (your browser reaches the API on your own machine, so plain `ws` is fine).
Notes: on Mac/Windows Docker Desktop there is no `getent group docker`; the socket group differs, so you may need `DOCKER_GID=0` or Docker Desktop's setting. `docker-compose.prod.yml` passes `API_URL`/`NEXT_PUBLIC_API_WS` as runtime env only; if the web build doesn't pick them up, rebuild the web image with `--build-arg API_URL=… --build-arg NEXT_PUBLIC_API_WS=…`.

## B. API on your computer, web on Render, via a temporary HTTPS tunnel
1. Start only the API stack as in A, but without the web service: `docker compose -f docker-compose.prod.yml --env-file .env up -d postgres redis api`.
2. Install `cloudflared` and run `cloudflared tunnel --url http://localhost:4000`. It prints `https://<random>.trycloudflare.com`.
3. In Render, set `API_URL=https://<random>.trycloudflare.com` and `NEXT_PUBLIC_API_WS=wss://<random>.trycloudflare.com` **before** the first build (both are baked in at build time).
4. In `.env` set `WEB_ORIGIN` to your Render web URL and `API_ORIGIN` to the tunnel URL, then `docker compose … up -d api` to restart the API.
5. The tunnel URL changes on every restart, which forces a Render rebuild. Previews need wildcard hostnames, which quick tunnels don't provide, so **live preview will not work** in this mode; everything else should.
