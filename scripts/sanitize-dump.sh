#!/usr/bin/env bash
# Sanitize a PostgreSQL custom-format dump: mask PII, truncate audit/log tables.
# Outputs a new sanitized dump suitable for dev/staging use.
#
# Usage:
#   ./scripts/sanitize-dump.sh <input.dump> [output.dump]
#
# If output path is omitted, writes to <input-basename>-sanitized-<date>.dump
# in the same directory as the input file.
#
# Required env (for throwaway DB):
#   SANITIZE_DB_URL  — postgres URL for a throwaway DB (created/dropped here)
#                      Default: postgres://delovoy:delovoy@localhost:5432/sanitize_tmp
#
# Dependencies: pg_restore, psql, pg_dump (same major version as the dump)
set -euo pipefail

INPUT="${1:-}"
if [ -z "$INPUT" ]; then
  echo "Usage: $0 <input.dump> [output.dump]" >&2
  exit 1
fi
if [ ! -f "$INPUT" ]; then
  echo "ERROR: file not found: $INPUT" >&2
  exit 1
fi

TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
DEFAULT_OUTPUT="$(dirname "$INPUT")/$(basename "${INPUT%.dump}")-sanitized-${TIMESTAMP}.dump"
OUTPUT="${2:-$DEFAULT_OUTPUT}"

SANITIZE_DB_URL="${SANITIZE_DB_URL:-postgres://delovoy:delovoy@localhost:5432/sanitize_tmp}"
# Extract DB name from URL for createdb/dropdb
SANITIZE_DB_NAME="${SANITIZE_DB_URL##*/}"
# Base URL without the DB name (for createdb/dropdb)
SANITIZE_BASE_URL="${SANITIZE_DB_URL%/*}"

log() { echo "[$(date -u +%FT%TZ)] $*"; }

log "==> Sanitize: $INPUT → $OUTPUT"
log "    Throwaway DB: $SANITIZE_DB_NAME"

# Во временной базе лежат настоящие данные — убираем её при любом исходе.
drop_tmp_db() {
  psql "${SANITIZE_BASE_URL}/postgres" -qc "DROP DATABASE IF EXISTS \"${SANITIZE_DB_NAME}\";" 2>/dev/null || true
}
trap drop_tmp_db EXIT

# 1. Drop + recreate throwaway DB
log "Step 1/4: Creating throwaway DB..."
drop_tmp_db
psql "${SANITIZE_BASE_URL}/postgres" -v ON_ERROR_STOP=1 -qc "CREATE DATABASE \"${SANITIZE_DB_NAME}\";"

# 2. Restore dump into throwaway DB
log "Step 2/4: Restoring dump..."
pg_restore --no-owner --no-privileges --no-comments \
  -d "$SANITIZE_DB_URL" "$INPUT" 2>/dev/null || {
  # pg_restore exits non-zero on warnings (e.g. missing extensions) — check if data landed
  TABLE_COUNT=$(psql "$SANITIZE_DB_URL" -tAc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';" 2>/dev/null || echo "0")
  if [ "$TABLE_COUNT" -lt "5" ]; then
    log "ERROR: pg_restore failed — only $TABLE_COUNT tables found"
    exit 1
  fi
  log "WARN: pg_restore completed with warnings (expected for extension mismatches)"
}

# 3. Apply PII masks
# Списки таблиц и колонок, маски и итоговая проверка — в sanitize-dump.sql.
# Одна транзакция и ON_ERROR_STOP: либо обезличено всё, либо дамп не выходит.
log "Step 3/4: Masking PII and verifying..."
psql "$SANITIZE_DB_URL" -X -v ON_ERROR_STOP=1 --single-transaction \
  -f "$(dirname "${BASH_SOURCE[0]}")/sanitize-dump.sql"

log "    PII masking complete"

# 4. Dump sanitized DB to output file
log "Step 4/4: Dumping sanitized DB → $OUTPUT..."
pg_dump "$SANITIZE_DB_URL" --no-owner --no-privileges --format=custom -Z 6 -f "$OUTPUT"

SIZE_HUMAN="$(du -h "$OUTPUT" | cut -f1)"
log "    Output: $OUTPUT ($SIZE_HUMAN)"

log "==> Done. Sanitized dump: $OUTPUT"
