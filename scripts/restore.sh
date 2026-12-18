#!/usr/bin/env bash
# Restore into an EMPTY database (refuses a non-empty one unless FORCE=1). Usage: DATABASE_URL=... scripts/restore.sh db-XXXX.dump [files-XXXX.tar.gz]
set -euo pipefail
DUMP="${1:?dump file}"; FILES="${2:-}"; : "${DATABASE_URL:?DATABASE_URL required}"
N="$(psql "$DATABASE_URL" -Atc "select count(*) from information_schema.tables where table_schema='public'")"
if [ "$N" != "0" ] && [ "${FORCE:-0}" != "1" ]; then echo "target database has $N tables; refusing (set FORCE=1 to restore over it)"; exit 1; fi
pg_restore --no-owner --clean --if-exists --dbname "$DATABASE_URL" "$DUMP"
[ -n "$FILES" ] && tar -C "${BLOOM_DATA:-/var/lib/bloom}" -xzf "$FILES"
echo "restore complete; run: pnpm --filter @bloom/db exec prisma migrate deploy"
