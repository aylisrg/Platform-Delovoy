#!/usr/bin/env bash
# Тест маскировки логов, которые ops-workflow печатают в публичные логи Actions.
# Запуск: bash scripts/__tests__/mask-logs.test.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
mask() { printf '%s\n' "$1" | sh "$ROOT/scripts/mask-logs.sh"; }

# Каждая строка — образец лога; слово LEAK и перечисленные значения — то, чего
# в выводе быть не должно.
leaks() {
  local out; out=$(mask "$1"); shift
  for value in "$@"; do
    if grep -qF -- "$value" <<<"$out"; then echo "FAIL: «$value» осталось в: $out"; exit 1; fi
  done
}

# crontab: та самая строка, которую ставит deploy.yml.
CRON="*/5 * * * * curl -fsS -H 'Authorization: Bearer LEAKcronsecret' https://delovoy-park.ru/api/cron/notifications > /dev/null 2>&1"
leaks "$CRON" LEAK
grep -qF 'https://delovoy-park.ru/api/cron/notifications' <<<"$(mask "$CRON")" \
  || { echo "FAIL: из crontab пропал путь задачи — диагностика бесполезна"; exit 1; }
leaks '* * * * * curl https://delovoy-park.ru/api/cron/process-outgoing?token=LEAKold' LEAK
leaks 'CRON_SECRET=LEAKvalue' LEAK
leaks 'postgresql://delovoy:LEAKpass@postgres:5432/delovoy_park' LEAK
leaks 'headers: { authorization: "Bearer LEAK.a-b_c", cookie: "authjs.session-token=LEAK2" }' LEAK
leaks 'authorization: Bearer LEAKheader' LEAK
leaks 'Cookie: authjs.session=LEAKc1; csrf=LEAKc2' LEAK
leaks 'sent Bearer LEAKlone' LEAK
leaks 'GET /auth/signin?code=LEAKcode' LEAK
leaks 'jwt eyJhbGciOi.LEAKpayload.LEAKsig rejected' LEAK
leaks 'POST /bot123:LEAKshort/getMe' LEAK
leaks 'body={"token":"LEAKa","password":"LEAKb","apiKey":"LEAKc"}' LEAK
leaks 'fetch https://api.telegram.org/bot1234567890:AAE-LEAKxxxxxxxxxxxxxxxxxxxxxxxxxxxx/sendMessage failed' LEAK 1234567890
leaks 'bot token 1234567890:AAELEAKxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' LEAK

# Токены в путях nginx и приложения.
leaks '"GET /booking/LEAKtoken?x=1 HTTP/2.0" 500' LEAK
leaks '"GET /api/booking/LEAKtoken HTTP/2.0" 500' LEAK
leaks '"GET /r/LEAK12 HTTP/2.0" 302' LEAK
leaks 'POST /api/payments/yookassa/webhook/LEAKhook 500' LEAK
leaks 'GET /api/auth/callback/email?callbackUrl=%2Fdashboard&token=LEAKmagic&email=ivan%40mail.ru' LEAK 'ivan'
leaks 'GET /api/gazebos/bookings/cm4x9q2ab0001l508abcdxyz 404' cm4x9q2ab0001

# Персональные данные.
leaks 'user ivan.petrov+x@mail.example.ru not found' ivan mail.example
leaks 'call from +7 (916) 123-45-67 failed' 123-45 916
leaks 'clientPhone: "89161234567", next=79161234568' 9161234567 9161234568
leaks 'phones 79161234567 79161234568' 9161234567 9161234568
leaks 'tel=9161234567' 9161234567
leaks 'phone=%2B79161234567&x=1' 9161234567
leaks 'chat_id: 987654321 blocked, chatId=-1001234567890' 987654321 1001234567890
leaks '95.31.18.119 - - [24/Dec/2026:05:18:43 +0000] "GET / HTTP/2.0" 200' 18.119
leaks 'client: 2a00:1370:8190:3f0a:1c2d:aaaa:bbbb:cccc, server: x' 1370 cccc

# Полезное для диагностики остаётся.
keeps() { local out; out=$(mask "$1"); [ "$out" = "$1" ] || { echo "FAIL: испорчена строка"; echo " было:  $1"; echo " стало: $out"; exit 1; }; }
keeps '2026-12-24T05:18:43.120Z ERROR [booking] P2024 Timed out fetching a new connection from the pool (timeout: 20, limit: 10)'
keeps '[24/Dec/2026:05:18:43 +0000] "GET /api/health HTTP/2.0" 502 1766553523120'
keeps 'TypeError: Cannot read properties of undefined at /app/src/modules/cafe/service.ts:120:14'
keeps '2026/12/24 05:18:43 [error] 812#812: *5190 connect() failed (111: Connection refused) while connecting to upstream'
echo "mask-logs: OK"
