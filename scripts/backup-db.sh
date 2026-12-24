#!/usr/bin/env bash
# Ежедневный бекап PostgreSQL: локально + S3, с GFS-ротацией и записью в BackupLog.
# Вызывается из scripts/cron-backup.sh раз в сутки в 02:00 MSK.
#
# Обязательные env:
#   DATABASE_URL        — postgres URL для pg_dump
#   S3_ENDPOINT         — https://s3.timeweb.cloud (по умолчанию)
#   S3_BUCKET           — delovoy-backups
#   S3_ACCESS_KEY       — aws-like access key
#   S3_SECRET_KEY       — aws-like secret key
# Опциональные env:
#   BACKUP_DIR          — локальный кэш (по умолчанию /opt/backups/postgres)
#   BACKUP_TYPE         — DAILY (default) | WEEKLY | MONTHLY | MANUAL
#   BACKUP_KIND_DIR     — префикс в S3 (default соответствует BACKUP_TYPE)
#   DB_NAME             — имя БД (default delovoy_park)
#   UPLOADS_DIR         — загрузки приложения (по умолчанию /var/www/delovoy/uploads)
#   BACKUP_NOTIFY_ON_SUCCESS — "true"|"false" (default false — TG только на fail)
#   TELEGRAM_BOT_TOKEN, TELEGRAM_ADMIN_CHAT_ID — для алертов
#   BACKUPLOG_API_URL   — опционально, POST для записи BackupLog через приложение
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/opt/backups/postgres}"
DB_NAME="${DB_NAME:-delovoy_park}"
BACKUP_TYPE="${BACKUP_TYPE:-DAILY}"
S3_ENDPOINT="${S3_ENDPOINT:-https://s3.timeweb.cloud}"
S3_BUCKET="${S3_BUCKET:-delovoy-backups}"
NOTIFY_ON_SUCCESS="${BACKUP_NOTIFY_ON_SUCCESS:-false}"
TIMESTAMP="$(date +%Y%m%d_%H%M%S)"

# Map type → subdir
case "$BACKUP_TYPE" in
  DAILY)         SUBDIR="daily";;
  WEEKLY)        SUBDIR="weekly";;
  MONTHLY)       SUBDIR="monthly";;
  PRE_MIGRATION) SUBDIR="pre-migration";;
  MANUAL)        SUBDIR="manual";;
  *)             SUBDIR="daily";;
esac
SUBDIR="${BACKUP_KIND_DIR:-$SUBDIR}"

LOCAL_SUBDIR="${BACKUP_DIR}/${SUBDIR}"
BACKUP_FILE="${LOCAL_SUBDIR}/${DB_NAME}_${BACKUP_TYPE}_${TIMESTAMP}.dump"
S3_KEY="${SUBDIR}/${DB_NAME}_${BACKUP_TYPE}_${TIMESTAMP}.dump"
S3_URI="s3://${S3_BUCKET}/${S3_KEY}"

mkdir -p "$LOCAL_SUBDIR"

log() {
  echo "[$(date -u +%FT%TZ)] $*"
}

tg_alert() {
  local level="$1"
  local text="$2"
  if [ -n "${TELEGRAM_BOT_TOKEN:-}" ] && [ -n "${TELEGRAM_ADMIN_CHAT_ID:-}" ]; then
    curl -sS --max-time 15 -X POST "${TELEGRAM_API_ROOT:-https://api.telegram.org}/bot${TELEGRAM_BOT_TOKEN}/sendMessage" \
      --data-urlencode "chat_id=${TELEGRAM_ADMIN_CHAT_ID}" \
      --data-urlencode "text=${level} [$(hostname)] ${text}" \
      --data-urlencode "parse_mode=HTML" \
      > /dev/null 2>&1 || true
  fi
}

insert_backup_log() {
  local status="$1"
  local size_bytes="$2"
  local storage_path="$3"
  local error="${4:-}"
  local duration_ms="${5:-NULL}"

  # Primary path: record via Postgres directly (cheap, no HTTP)
  local error_sql="NULL"
  if [ -n "$error" ]; then
    # Escape single quotes for SQL
    error_sql="'$(printf '%s' "$error" | sed "s/'/''/g")'"
  fi

  local storage_sql="NULL"
  if [ -n "$storage_path" ]; then
    storage_sql="'$(printf '%s' "$storage_path" | sed "s/'/''/g")'"
  fi

  local size_sql="NULL"
  if [ -n "$size_bytes" ] && [ "$size_bytes" != "0" ]; then
    size_sql="$size_bytes"
  fi

  local uuid
  uuid="$(uuidgen 2>/dev/null || cat /proc/sys/kernel/random/uuid)"

  run_psql "
    INSERT INTO \"BackupLog\" (
      \"id\", \"type\", \"status\", \"sizeBytes\", \"storagePath\",
      \"durationMs\", \"error\", \"createdAt\", \"completedAt\"
    ) VALUES (
      '${uuid}', '${BACKUP_TYPE}', '${status}', ${size_sql}, ${storage_sql},
      ${duration_ms}, ${error_sql}, NOW(), NOW()
    );
  " > /dev/null 2>&1 || log "WARN: failed to INSERT BackupLog (DB unreachable?)"
}

# --- DB access mode ---
# На VPS-хосте pg_dump/psql не установлены, а Postgres живёт в контейнере
# без опубликованного порта — тогда работаем через docker exec. В окружениях
# с прямым доступом (compose-профиль backup, CI) используется DATABASE_URL.
PG_CONTAINER="${PG_CONTAINER:-delovoy-postgres}"
DB_USER="${DB_USER:-delovoy}"
if command -v pg_dump > /dev/null 2>&1 && [ -z "${FORCE_DOCKER_PG:-}" ]; then
  PG_MODE="direct"
else
  PG_MODE="docker"
fi

run_pg_dump() {
  if [ "$PG_MODE" = "direct" ]; then
    pg_dump "$DATABASE_URL" --no-owner --no-privileges --format=custom -Z 3 -f "$BACKUP_FILE"
  else
    docker exec -i "$PG_CONTAINER" pg_dump -U "$DB_USER" -d "$DB_NAME" \
      --no-owner --no-privileges --format=custom -Z 3 > "$BACKUP_FILE" \
      || { rm -f "$BACKUP_FILE"; return 1; }
  fi
}

run_psql() {
  if [ "$PG_MODE" = "direct" ]; then
    psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -c "$1"
  else
    docker exec -i "$PG_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -v ON_ERROR_STOP=1 -c "$1"
  fi
}

log "Starting ${BACKUP_TYPE} backup of ${DB_NAME}… (pg mode: ${PG_MODE})"
START_TIME=$SECONDS

# --- Dump ---
if ! run_pg_dump; then
  ERR_MSG="pg_dump failed for ${DB_NAME}"
  log "ERROR: $ERR_MSG"
  tg_alert "🚨 CRITICAL:" "Бекап ${BACKUP_TYPE} БД ${DB_NAME} упал на pg_dump"
  insert_backup_log "FAILED" "0" "" "$ERR_MSG"
  exit 1
fi

SIZE_BYTES="$(stat -c%s "$BACKUP_FILE" 2>/dev/null || stat -f%z "$BACKUP_FILE")"
SIZE_HUMAN="$(du -h "$BACKUP_FILE" | cut -f1)"
log "Dump created: $BACKUP_FILE ($SIZE_HUMAN)"

# --- S3 upload ---
# Outcome:
#   S3_UPLOADED=true  → status=SUCCESS, storage_path=s3://…
#   S3_UPLOADED=false, S3 configured + upload attempted + failed → status=PARTIAL,
#                      storage_path=local dump, TG warning (данные только на VPS)
#   S3_UPLOADED=false, S3 creds missing → status=SUCCESS (S3 feature disabled
#                      by config — не deployment failure), storage_path=local
S3_UPLOADED=false
S3_ATTEMPTED=false
S3_ERROR=""
if command -v aws >/dev/null 2>&1 && [ -n "${S3_ACCESS_KEY:-}" ] && [ -n "${S3_SECRET_KEY:-}" ]; then
  S3_ATTEMPTED=true
  if AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY" \
     AWS_SECRET_ACCESS_KEY="$S3_SECRET_KEY" \
     aws s3 cp "$BACKUP_FILE" "$S3_URI" \
       --endpoint-url "$S3_ENDPOINT" \
       --quiet; then
    log "Uploaded to $S3_URI"
    S3_UPLOADED=true
  else
    S3_ERROR="aws s3 cp exited non-zero (endpoint=${S3_ENDPOINT}, bucket=${S3_BUCKET})"
    log "WARN: S3 upload failed — keeping local copy; marking backup PARTIAL"
    tg_alert "⚠️ WARNING:" "Backup created locally but S3 upload failed; status=PARTIAL (данные на VPS, в S3 отсутствуют)"
  fi
else
  log "WARN: aws CLI or S3 creds missing — skipping S3 upload"
fi

STORAGE_PATH="$BACKUP_FILE"
if [ "$S3_UPLOADED" = "true" ]; then
  STORAGE_PATH="$S3_URI"
fi

# Determine final status: PARTIAL only if we actually tried S3 and failed.
if [ "$S3_ATTEMPTED" = "true" ] && [ "$S3_UPLOADED" = "false" ]; then
  FINAL_STATUS="PARTIAL"
  FINAL_ERROR="$S3_ERROR"
else
  FINAL_STATUS="SUCCESS"
  FINAL_ERROR=""
fi

# --- GFS rotation (only for DAILY runs) ---
if [ "$BACKUP_TYPE" = "DAILY" ]; then
  DOW="$(date +%u)"   # 1=Mon … 7=Sun
  DOM="$(date +%d)"

  # Weekly copy on Sundays
  if [ "$DOW" = "7" ]; then
    WEEKLY_DIR="${BACKUP_DIR}/weekly"
    mkdir -p "$WEEKLY_DIR"
    cp "$BACKUP_FILE" "${WEEKLY_DIR}/$(basename "$BACKUP_FILE")" || true
    log "Weekly copy created"
  fi

  # Monthly copy on day 01
  if [ "$DOM" = "01" ]; then
    MONTHLY_DIR="${BACKUP_DIR}/monthly"
    mkdir -p "$MONTHLY_DIR"
    cp "$BACKUP_FILE" "${MONTHLY_DIR}/$(basename "$BACKUP_FILE")" || true
    log "Monthly copy created"
  fi

  # Retention: 7d daily, 28d weekly, 90d monthly (locally). S3 lifecycle handles remote.
  find "${BACKUP_DIR}/daily"   -name "*.dump" -mtime +7  -delete 2>/dev/null || true
  find "${BACKUP_DIR}/weekly"  -name "*.dump" -mtime +28 -delete 2>/dev/null || true
  find "${BACKUP_DIR}/monthly" -name "*.dump" -mtime +90 -delete 2>/dev/null || true
fi

# --- Загрузки (фото меню, скриншоты обращений) ---
# В БД лежат только имена файлов, поэтому без этого архива восстановленная база
# ссылалась бы в пустоту. Сбой здесь не портит статус дампа БД — только алерт.
# Архив пишем, лишь когда состав файлов изменился: отпечаток стоит в имени.
backup_uploads() {
  local dir="${UPLOADS_DIR:-/var/www/delovoy/uploads}"
  local dest="${BACKUP_DIR}/uploads" sudo_cmd="" fingerprint latest file
  [ "$(id -u)" != "0" ] && sudo_cmd="sudo -n"
  if [ -z "$($sudo_cmd find "$dir" -type f -print -quit 2>/dev/null)" ]; then
    log "Uploads: nothing to archive in ${dir}"
    return 0
  fi
  mkdir -p "$dest" && chmod 700 "$dest" || return 1
  fingerprint="$($sudo_cmd find "$dir" -type f -printf '%P %s %T@\n' | sort | sha256sum | cut -c1-12)" || return 1
  latest="$(find "$dest" -maxdepth 1 -type f -name 'uploads_*.tar' | sort | tail -n 1)"
  case "$latest" in
    *"_${fingerprint}.tar") log "Uploads: unchanged since $(basename "$latest")"; return 0 ;;
  esac
  file="${dest}/uploads_${TIMESTAMP}_${fingerprint}.tar"
  if ! (umask 077; $sudo_cmd tar -C "$dir" -cf - . > "${file}.part"); then
    rm -f "${file}.part"
    return 1
  fi
  mv "${file}.part" "$file" || return 1
  log "Uploads archived: ${file} ($(du -h "$file" | cut -f1))"
  # По числу, а не по возрасту: давно не менявшиеся файлы живут в одном старом архиве.
  find "$dest" -maxdepth 1 -type f -name 'uploads_*.tar' | sort -r | tail -n +8 \
    | while IFS= read -r old; do rm -f -- "$old"; done
  if [ "$S3_ATTEMPTED" = "true" ]; then
    AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY" AWS_SECRET_ACCESS_KEY="$S3_SECRET_KEY" \
      aws s3 cp "$file" "s3://${S3_BUCKET}/uploads/$(basename "$file")" \
        --endpoint-url "$S3_ENDPOINT" --quiet && return 0
    # Имя без отпечатка: завтра архив снимется заново и снова уйдёт в S3.
    mv "$file" "${dest}/uploads_${TIMESTAMP}_local.tar"
    return 1
  fi
}
if [ "$BACKUP_TYPE" = "DAILY" ] && ! backup_uploads; then
  log "WARN: uploads backup failed"
  tg_alert "⚠️ WARNING:" "Дамп БД снят, но архив загрузок (фото меню, скриншоты) не удался"
fi

DURATION_MS=$(( (SECONDS - START_TIME) * 1000 ))
insert_backup_log "$FINAL_STATUS" "$SIZE_BYTES" "$STORAGE_PATH" "$FINAL_ERROR" "$DURATION_MS"

if [ "$FINAL_STATUS" = "PARTIAL" ]; then
  log "Backup completed with status=PARTIAL (${DURATION_MS}ms, ${SIZE_HUMAN}) — local only, S3 missing"
else
  log "Backup completed successfully (${DURATION_MS}ms, ${SIZE_HUMAN})"
  if [ "$NOTIFY_ON_SUCCESS" = "true" ]; then
    tg_alert "✅" "Бекап ${BACKUP_TYPE} ok — ${SIZE_HUMAN} → ${STORAGE_PATH}"
  fi
fi
