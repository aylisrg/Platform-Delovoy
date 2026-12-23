#!/bin/sh
# Сводка 5xx из nginx-perf.log: stdin — строки лога, stdout — топ-5
# «<число>× <статус> <метод> <путь>».
#
# Кто зовёт: scripts/local-watchdog.sh (текст алерта) и ops-diagnose в
# timeweb-manage.yml. Логи Actions публичны, а в путях бывают секреты
# (/booking/<token>, /r/<code>, /payments/yookassa/webhook/<secret>), поэтому
# сегмент выводится, только если похож на имя роута: строчная латиница, до 24
# символов и не сразу после booking/r/webhook. Всё остальное — «*». Заодно вывод
# безопасен для parse_mode=HTML. awk без интервалов {n,m}: на VPS может быть mawk.
awk '
function field(name,   re, s) {
    re = "\"" name "\":\"?[^\",}]*"
    if (!match($0, re)) return ""
    s = substr($0, RSTART, RLENGTH)
    sub("^\"" name "\":\"?", "", s)
    return s
}
function mask(uri,   n, i, parts, out, prev) {
    n = split(uri, parts, "/")
    out = ""; prev = ""
    for (i = 2; i <= n && i <= 7; i++) {
        if (parts[i] == "") continue
        if (parts[i] ~ /^[a-z_][a-z._-]*$/ && length(parts[i]) <= 24 \
            && prev != "booking" && prev != "r" && prev != "webhook")
            out = out "/" parts[i]
        else
            out = out "/*"
        prev = parts[i]
    }
    return out == "" ? "/" : out
}
/"status":5[0-9][0-9]/ {
    method = field("method")
    if (method !~ /^[A-Z]+$/) method = "?"
    count[field("status") " " method " " mask(field("uri"))]++
}
END { for (k in count) print count[k] "× " k }
' | sort -rn | head -5
