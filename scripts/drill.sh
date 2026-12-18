#!/usr/bin/env bash
# Disaster-recovery drill: back up, restore into a scratch database, and compare row counts. Needs createdb/dropdb rights.
set -euo pipefail
: "${DATABASE_URL:?}"; T="$(mktemp -d)"; SCRATCH="bloom_drill_$$"; BASE="${DATABASE_URL%/*}"
DATABASE_URL="$DATABASE_URL" BLOOM_DATA="$T/none" "$(dirname "$0")/backup.sh" "$T" 1 >/dev/null
psql "$BASE/postgres" -qc "create database $SCRATCH"; trap 'psql "$BASE/postgres" -qc "drop database if exists $SCRATCH"; rm -rf "$T"' EXIT
DATABASE_URL="$BASE/$SCRATCH" "$(dirname "$0")/restore.sh" "$T"/db-*.dump >/dev/null
for t in '"User"' '"Workspace"' '"Project"' '"AuditLog"'; do a="$(psql "$DATABASE_URL" -Atc "select count(*) from $t" 2>/dev/null || echo n/a)"; b="$(psql "$BASE/$SCRATCH" -Atc "select count(*) from $t" 2>/dev/null || echo n/a)"; echo "$t original=$a restored=$b"; [ "$a" = "$b" ] || { echo "MISMATCH"; exit 1; }; done
echo "DR drill OK"
