#!/usr/bin/env bash
# Logical Postgres backup + project-file/git archive. Usage: DATABASE_URL=... BLOOM_DATA=/var/lib/bloom scripts/backup.sh [outdir] [keep-days]
# Encrypt before shipping off-host, e.g.: age -r <pubkey> -o backup.tar.age backup.tar   (the DB contains encrypted-at-rest secrets, but ALSO keep MASTER_KEY safely elsewhere: without it provider keys/integrations are unrecoverable)
set -euo pipefail
OUT="${1:-./backups}"; KEEP="${2:-14}"; TS="$(date -u +%Y%m%dT%H%M%SZ)"; DATA="${BLOOM_DATA:-/var/lib/bloom}"
: "${DATABASE_URL:?DATABASE_URL required}"; mkdir -p "$OUT"; umask 077
pg_dump --format=custom --no-owner "$DATABASE_URL" > "$OUT/db-$TS.dump"
[ -d "$DATA" ] && tar -C "$DATA" -czf "$OUT/files-$TS.tar.gz" . || echo "no $DATA, skipping file archive"
pg_restore --list "$OUT/db-$TS.dump" >/dev/null && echo "verified: $OUT/db-$TS.dump readable"
find "$OUT" -name 'db-*.dump' -mtime +"$KEEP" -delete; find "$OUT" -name 'files-*.tar.gz' -mtime +"$KEEP" -delete
echo "backup $TS done"
