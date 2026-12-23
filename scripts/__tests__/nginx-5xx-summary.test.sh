#!/usr/bin/env bash
# Тест сводки 5xx: счёт, сортировка и маскировка секретов в путях.
# Запуск: bash scripts/__tests__/nginx-5xx-summary.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
fail() { echo "FAIL: $1"; echo "$OUT"; exit 1; }
row() { printf '{"time":"2026-12-23T07:00:00+00:00","status":%s,"request_time":0.010,"upstream_time":"0.010","method":"%s","uri":"%s"}\n' "$1" "$2" "$3"; }
run() { sh "$ROOT/scripts/nginx-5xx-summary.sh"; }

OUT=$({ row 500 GET /api/auth/error; row 500 GET /api/auth/error; row 500 GET /api/auth/error
        row 200 GET /; row 404 GET /status/500; row 502 GET /; } | run)
[ "$OUT" = "3× 500 GET /api/auth/error
1× 502 GET /" ] || fail "counts or order"

OUT=$({ row 500 GET /booking/abcdefsecret; row 500 GET /api/booking/abcdefsecret; row 500 GET /r/abcdefsecret
        row 500 POST /api/payments/yookassa/webhook/abcdefsecret
        row 500 GET /api/gazebos/bookings/cm4x9secret0001; } | run)
grep -q secret <<<"$OUT" && fail "secret path segment leaked"
grep -qF '1× 500 POST /api/payments/yookassa/webhook/*' <<<"$OUT" || fail "webhook route not recognisable"
grep -qF '1× 500 GET /api/gazebos/bookings/*' <<<"$OUT" || fail "booking id not masked"

OUT=$(row 500 GET '/<b>&x' | run)
[ "$OUT" = "1× 500 GET /*" ] || fail "HTML not neutralised"

OUT=$(row 200 GET / | run); [ -z "$OUT" ] || fail "no 5xx must print nothing"

OUT=$(for p in a b c d e f g; do row 500 GET "/$p"; done | run)
[ "$(wc -l <<<"$OUT")" -eq 5 ] || fail "top must be capped at 5"
echo "nginx-5xx-summary: OK"
