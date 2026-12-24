#!/usr/bin/env bash
# Вотчдог не сносит контейнер идущей миграции и не печатает сырой лог приложения.
# Запуск: bash scripts/__tests__/watchdog-remediate.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
fail() { echo "FAIL: $1"; cat "$T/out"; exit 1; }
mkdir -p "$T/bin" "$T/app/scripts"
cat > "$T/bin/docker" <<'DOCKER'
#!/usr/bin/env bash
echo "$*" >> "$CALLS"
case "$*" in
  'ps -a --filter name=-run-'*) printf 'park-app-run-young\npark-app-run-old\n' ;;
  'inspect park-app-run-young --format {{.Created}}') date -u -d '-2 minutes' +%Y-%m-%dT%H:%M:%S.123456789Z ;;
  'inspect park-app-run-old --format {{.Created}}') date -u -d '-3 hours' +%Y-%m-%dT%H:%M:%S.123456789Z ;;
  logs*) echo 'ERROR user ivan@mail.ru Bearer LEAKtoken' ;;
esac
DOCKER
printf '#!/bin/sh\nexit 0\n' > "$T/bin/curl"            # сайт отвечает
printf '#!/bin/sh\nexit 0\n' > "$T/bin/sudo"
chmod +x "$T/bin/"*
run() { : > "$T/calls"; CALLS="$T/calls" COMPOSE_DIR="$T/app" PATH="$T/bin:$PATH" \
  bash "$ROOT/scripts/watchdog-remediate.sh" > "$T/out" 2>&1; }

run
grep -q '^rm -f .*park-app-run-old' "$T/calls" || fail "брошенный контейнер не убран"
if grep '^rm ' "$T/calls" | grep -q young; then fail "снесён контейнер идущей команды"; fi
grep -q 'WATCHDOG_RESULT=healthy' "$T/out" || fail "нет итоговой строки"
# Фильтра на сервере ещё нет — сырой лог не печатаем вовсе.
if grep -qE 'LEAK|ivan' "$T/out"; then fail "лог напечатан без маскировки"; fi

cp "$ROOT/scripts/mask-logs.sh" "$T/app/scripts/"
run
grep -q 'ERROR user' "$T/out" || fail "замаскированный лог пропал"
if grep -qE 'LEAK|ivan' "$T/out"; then fail "лог напечатан без маскировки"; fi
echo "watchdog-remediate: OK"
