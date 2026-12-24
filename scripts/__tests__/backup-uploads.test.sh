#!/usr/bin/env bash
# Ежедневный бэкап сохраняет и загруженные файлы, а не только дамп БД.
# Запуск: bash scripts/__tests__/backup-uploads.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $1"; cat "$T/out" 2>/dev/null; exit 1; }

mkdir -p "$T/bin" "$T/uploads/cafe" "$T/uploads/feedback"
printf '#!/bin/sh\nfor a; do last=$a; done\nprintf PGDMP > "$last"\n' > "$T/bin/pg_dump"
printf '#!/bin/sh\necho "$*" >> "%s/sql"\n' "$T" > "$T/bin/psql"
# Раннер CI работает не от root; настоящий sudo в тесте не нужен.
printf '#!/bin/sh\n[ "$1" = "-n" ] && shift\nexec "$@"\n' > "$T/bin/sudo"
chmod +x "$T/bin/"*
run() {
  env -i PATH="$T/bin:$PATH" HOME="$T" DATABASE_URL=postgresql://x BACKUP_DIR="$T/b" \
    UPLOADS_DIR="$T/uploads" "$@" bash "$ROOT/scripts/backup-db.sh" > "$T/out" 2>&1 || fail "backup-db.sh упал"
}
archives() { find "$T/b/uploads" -name 'uploads_*.tar' 2>/dev/null | wc -l; }

run; [ "$(archives)" = 0 ] || fail "пустой каталог не нужно архивировать"

echo photo > "$T/uploads/cafe/a.png"; echo shot > "$T/uploads/feedback/b.png"
run; [ "$(archives)" = 1 ] || fail "архив загрузок не создан"
mkdir "$T/restored"; tar -C "$T/restored" -xf "$T"/b/uploads/uploads_*.tar
diff -r "$T/uploads" "$T/restored" || fail "архив не совпадает с каталогом"

run; [ "$(archives)" = 1 ] || fail "неизменённые файлы архивируются повторно"
run BACKUP_TYPE=MANUAL; [ "$(archives)" = 1 ] || fail "архив только в ежедневном бэкапе"

# Старых архивов остаётся 7, самый новый — среди них.
for i in $(seq -w 1 9); do echo x > "$T/b/uploads/uploads_2020010${i}_000000_aaaaaaaaaaa${i}.tar"; done
echo new > "$T/uploads/cafe/c.png"
run; [ "$(archives)" = 7 ] || fail "ротация: ожидали 7 архивов, есть $(archives)"
# Ищем по всем: два архива одной секунды в списке имён могут поменяться местами.
{ grep -l 'cafe/c.png' "$T"/b/uploads/*.tar || true; } | grep -q . || fail "новый архив удалён ротацией"

# Копия не дошла до S3 — завтра она снимается и отправляется заново.
printf '#!/bin/sh\ncase "$*" in *uploads*) exit 1;; esac\n' > "$T/bin/aws"; chmod +x "$T/bin/aws"
s3() { run S3_BUCKET=b S3_ENDPOINT=https://s3 S3_ACCESS_KEY=k S3_SECRET_KEY=s; }
echo s3 > "$T/uploads/cafe/s3.png"
s3; grep -q 'uploads backup failed' "$T/out" || fail "сбой S3 прошёл молча"
printf '#!/bin/sh\necho "$*" >> "%s/aws"\n' "$T" > "$T/bin/aws"
s3; grep -q '/uploads/uploads_' "$T/aws" || fail "архив не отправлен в S3 повторно"

# Сбой архива не портит статус дампа БД и не оставляет обрывка.
printf '#!/bin/sh\nexit 2\n' > "$T/bin/tar"; chmod +x "$T/bin/tar"
echo more > "$T/uploads/cafe/d.png"; : > "$T/sql"
run; grep -q "'SUCCESS'" "$T/sql" || fail "дамп снят, но BackupLog не SUCCESS"
grep -q 'uploads backup failed' "$T/out" || fail "сбой архива прошёл молча"
[ -z "$(find "$T/b/uploads" -name '*.part')" ] || fail "остался недописанный архив"
echo "backup-uploads: OK"
