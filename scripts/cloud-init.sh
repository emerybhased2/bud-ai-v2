#!/bin/bash
# Paste into the "User data" / "Cloud-init" box when creating an Ubuntu 24.04 server (DigitalOcean, Hetzner, ...).
# Runs once as root at first boot. Log: /var/log/cloud-init-output.log. Secrets end up in /root/bloom/.env (mode 600).
set -euxo pipefail
export DEBIAN_FRONTEND=noninteractive

# ---- EDIT THESE (the Google pair is optional; you can add them later in /root/bloom/.env) ----
DOMAIN="bud-ai-v2-zn892.duckdns.org"
WEB_ORIGIN="https://bloom-web-mu-eight.vercel.app"
GOOGLE_CLIENT_ID=""
GOOGLE_CLIENT_SECRET=""
BRANCH="claude/ecstatic-gauss-i3gjbr"
# -----------------------------------------------------------------------------------------------

apt-get update -y
apt-get install -y git curl ufw debian-keyring debian-archive-keyring apt-transport-https gpg
curl -fsSL https://get.docker.com | sh
curl -fsSL 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
curl -fsSL 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' -o /etc/apt/sources.list.d/caddy-stable.list
apt-get update -y && apt-get install -y caddy

ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw --force enable

install -d -o 10001 -g 10001 /var/lib/bloom
docker pull node:22-alpine

cd /root
[ -d bloom ] || git clone -b "$BRANCH" https://github.com/emerybhased2/bud-ai-v2 bloom
cd bloom
umask 077
cat > .env <<ENVEOF
POSTGRES_PASSWORD=$(openssl rand -hex 24)
MASTER_KEY=$(openssl rand -hex 32)
METRICS_TOKEN=$(openssl rand -hex 24)
DOCKER_GID=$(getent group docker | cut -d: -f3)
WEB_ORIGIN=$WEB_ORIGIN
API_ORIGIN=https://$DOMAIN
PREVIEW_DOMAIN=preview.$DOMAIN
NEXT_PUBLIC_API_WS=wss://$DOMAIN
GOOGLE_CLIENT_ID=$GOOGLE_CLIENT_ID
GOOGLE_CLIENT_SECRET=$GOOGLE_CLIENT_SECRET
ENVEOF
chmod 600 .env

docker compose -f docker-compose.prod.yml --env-file .env up -d --build postgres redis api

cat > /etc/caddy/Caddyfile <<CADDY
$DOMAIN {
  reverse_proxy 127.0.0.1:4000
}
CADDY
systemctl reload caddy || systemctl restart caddy
echo "BLOOM SETUP DONE. Secrets: /root/bloom/.env"
