#!/usr/bin/env bash
# Объём проверок PR по списку изменённых файлов (stdin, путь на строку).
# Печатает строки для $GITHUB_OUTPUT:
#   code=true|false        нужны E2E и сборка Docker-образа
#   migrations=true|false  нужна сверка миграций со схемой
#
# Lint, Test и TypeScript Check от объёма не зависят и идут всегда.
# Пустой список означает «не удалось определить» и включает всё: лишний прогон
# дешевле пропущенной проверки. content/legal/*.md и любые .md вне корня —
# это код: тексты оферт попадают в образ и в сидер.
set -euo pipefail

code=false
migrations=false
seen=false

while IFS= read -r path || [ -n "$path" ]; do
  [ -n "$path" ] || continue
  seen=true
  case "$path" in
    docs/*|.claude/*|.github/ISSUE_TEMPLATE/*|.github/pull_request_template.md) ;;
    */*) code=true ;;
    *.md) ;;
    *) code=true ;;
  esac
  case "$path" in
    prisma/*|package.json|package-lock.json|.github/workflows/ci.yml|.github/actions/*) migrations=true ;;
  esac
done

if [ "$seen" = false ]; then
  code=true
  migrations=true
fi

echo "code=$code"
echo "migrations=$migrations"
