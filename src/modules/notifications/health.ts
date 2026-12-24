import { prisma } from "@/lib/db";
import { heartbeatId } from "@/lib/logger";
import { redis, redisAvailable } from "@/lib/redis";
import { telegramApi, type TelegramApiResult } from "@/lib/telegram/client";
import type { DeliveryFailureCode } from "./dispatch/types";

/**
 * Гистерезис транспортных флапов Telegram-проб (issue #708, 37 циклов
 * `notifications-down` за неделю).
 *
 * Замер 2026-09-03 (44 опроса health подряд): в 6 из 44 одна-две из трёх проб
 * (`getMe`, `getChat` админ-группы, `getChat` владельца — каждый раз разные)
 * падали транспортом — `Timeout after 2667ms … UND_ERR_CONNECT_TIMEOUT` — при
 * здоровых БД, очереди и heartbeat. То есть VPS → api.telegram.org рвётся на
 * секунды с вероятностью ~14 % на пробу, а site-watchdog с двумя попытками через
 * 10 с регулярно ловил оба окна и заводил инцидент.
 *
 * Два слоя защиты: (1) повтор пробы внутри запроса — только после
 * транспортного сбоя, ошибки API (`Unauthorized`, `chat not found`) не
 * повторяем, это настоящая поломка; (2) серия подряд опросов, где падали ТОЛЬКО
 * транспортом, считается в Redis — пока серия короче порога, health отдаёт
 * 200 c полем `degraded`, а не 503. Настоящий обрыв (минуты и дольше) набирает
 * порог за ~10 минут опросов watchdog'а и по-прежнему становится инцидентом.
 * Redis недоступен — гистерезиса нет, поведение прежнее (503 сразу).
 */
export const TELEGRAM_TRANSPORT_FLAP_STREAK = 3;
const TELEGRAM_TRANSPORT_FLAP_STREAK_KEY = "notifications:health:telegram-transport-flap-streak";
const TELEGRAM_TRANSPORT_FLAP_STREAK_TTL_SECONDS = 30 * 60;
const TELEGRAM_PROBE_TIMEOUT_MS = 5000;
/**
 * Повтор чуть длиннее первой попытки: при кастомном транспорте telegramApi
 * делит бюджет 8/15 на прокси и остаток на прямой api.telegram.org — у первой
 * попытки на прямой путь остаётся 2.3 с, и он «почти всегда не успевает».
 */
const TELEGRAM_PROBE_RETRY_TIMEOUT_MS = 6000;

/**
 * Крон process-outgoing считается мёртвым, если он молчит дольше этого порога
 * И при этом есть просроченные сообщения (#917). Раньше `ok` не смотрел ни на
 * cron, ни на очередь: 19 сообщений висели, а health падал только из-за Telegram.
 */
export const OUTGOING_CRON_STALE_MINUTES = 10;

/**
 * Отказы на стороне адресата: человек заблокировал бота или не запускал его.
 * Пайплайн при этом исправен — один такой сотрудник не должен час держать
 * health в 503 и будить watchdog.
 */
const RECIPIENT_SIDE_FAILURES: DeliveryFailureCode[] = ["BOT_BLOCKED", "BOT_NOT_STARTED", "USER_DEACTIVATED"];

export type NotificationsHealthCheck = {
  ok: boolean;
  /** Telegram-пробы не достучались по транспорту, но серия короче порога — терпим (issue #708). */
  degraded?: { reason: string; flapStreak: number; failedProbes: string[] };
  checks: {
    botToken: { ok: boolean; username?: string; reason?: string; transportError?: boolean };
    adminChat: { ok: boolean; title?: string; reason?: string; transportError?: boolean };
    ownerChat: { ok: boolean; reason?: string; transportError?: boolean };
    queue: { pending: number; failedLastHour: number; overdue?: number };
    cron: { lastRunAt: string | null; staleMin: number; ok?: boolean; reason?: string };
  };
};

/** Одна повторная попытка — только после транспортного сбоя (таймаут/DNS/обрыв). */
async function probeWithRetry<T>(
  call: (timeoutMs: number) => Promise<TelegramApiResult<T>>
): Promise<TelegramApiResult<T>> {
  const first = await call(TELEGRAM_PROBE_TIMEOUT_MS);
  if (first.ok || !first.transportError) return first;
  return call(TELEGRAM_PROBE_RETRY_TIMEOUT_MS);
}

async function probeBot(
  token: string
): Promise<NotificationsHealthCheck["checks"]["botToken"]> {
  const res = await probeWithRetry((timeoutMs) =>
    telegramApi<{ username?: string }>("getMe", undefined, { botToken: token, timeoutMs })
  );
  if (res.ok) return { ok: true, username: res.result?.username };
  return { ok: false, reason: res.description, transportError: res.transportError };
}

async function probeChat(
  token: string,
  chatId: string
): Promise<NotificationsHealthCheck["checks"]["adminChat"]> {
  const res = await probeWithRetry((timeoutMs) =>
    telegramApi<{ title?: string; first_name?: string }>(
      "getChat",
      { chat_id: chatId },
      { botToken: token, timeoutMs }
    )
  );
  if (res.ok) {
    return { ok: true, title: res.result?.title ?? res.result?.first_name };
  }
  return { ok: false, reason: res.description, transportError: res.transportError };
}

/** Длина текущей серии опросов с чисто транспортными сбоями; null — Redis недоступен/упал. */
async function bumpTransportFlapStreak(): Promise<number | null> {
  if (!redisAvailable) return null;
  try {
    const streak = await redis.incr(TELEGRAM_TRANSPORT_FLAP_STREAK_KEY);
    // TTL обновляем на каждом шаге: серия живёт, пока идут опросы; затихшие
    // на полчаса опросы = новая серия.
    await redis.expire(TELEGRAM_TRANSPORT_FLAP_STREAK_KEY, TELEGRAM_TRANSPORT_FLAP_STREAK_TTL_SECONDS);
    return streak;
  } catch {
    return null;
  }
}

async function clearTransportFlapStreak(): Promise<void> {
  if (!redisAvailable) return;
  try {
    await redis.del(TELEGRAM_TRANSPORT_FLAP_STREAK_KEY);
  } catch {
    // best-effort: следующая здоровая проба попробует снова
  }
}

export async function notificationsHealth(): Promise<NotificationsHealthCheck> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const adminChatEnv = process.env.TELEGRAM_ADMIN_CHAT_ID;
  const ownerChatId = process.env.TELEGRAM_OWNER_CHAT_ID;

  // Prefer DB-stored chat ID over env (same logic as /api/admin/telegram/test)
  let adminChatId = adminChatEnv;
  try {
    const sys = await prisma.module.findUnique({
      where: { slug: "system" },
      select: { config: true },
    });
    const cfg = (sys?.config as Record<string, unknown>) || {};
    adminChatId = (cfg.telegramAdminChatId as string) || adminChatEnv || "";
  } catch {
    adminChatId = adminChatEnv || "";
  }

  // Три Telegram-пробы независимы — гоняем их параллельно, а не по очереди.
  // При деградации транспорта (fallback на прямой api.telegram.org —
  // src/lib/telegram/client.ts) каждая проба может занять до своего полного
  // таймаута (5с), и три последовательных прогона подбирались к 15с — почти
  // вплотную к 20-секундному таймауту внешнего probe в site-watchdog.yml.
  // Сам health-чек становился источником ложного HTTP 000 (issue #708,
  // issue #455 п.5), а не только реальная деградация сети.
  const [botCheck, adminChatCheck, ownerProbe] = await Promise.all([
    !token
      ? Promise.resolve<NotificationsHealthCheck["checks"]["botToken"]>({
          ok: false,
          reason: "TELEGRAM_BOT_TOKEN not set",
        })
      : probeBot(token),
    !token
      ? Promise.resolve<NotificationsHealthCheck["checks"]["adminChat"]>({
          ok: false,
          reason: "bot token missing",
        })
      : !adminChatId
        ? Promise.resolve<NotificationsHealthCheck["checks"]["adminChat"]>({
            ok: false,
            reason: "TELEGRAM_ADMIN_CHAT_ID not set",
          })
        : probeChat(token, adminChatId),
    !token
      ? Promise.resolve<NotificationsHealthCheck["checks"]["adminChat"]>({ ok: false, reason: "bot token missing" })
      : !ownerChatId
        ? Promise.resolve<NotificationsHealthCheck["checks"]["adminChat"]>({
            ok: false,
            reason: "TELEGRAM_OWNER_CHAT_ID not set",
          })
        : probeChat(token, ownerChatId),
  ]);
  const ownerChatCheck: NotificationsHealthCheck["checks"]["ownerChat"] = {
    ok: ownerProbe.ok,
    reason: ownerProbe.reason,
    ...(ownerProbe.transportError ? { transportError: true } : {}),
  };

  // Queue stats
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  let queueCheck: NotificationsHealthCheck["checks"]["queue"] = {
    pending: 0,
    failedLastHour: 0,
  };
  try {
    const overdueBefore = new Date(Date.now() - OUTGOING_CRON_STALE_MINUTES * 60_000);
    const [pending, failedLastHour, overdue] = await Promise.all([
      prisma.outgoingNotification.count({
        where: { status: { in: ["PENDING", "DEFERRED"] } },
      }),
      prisma.outgoingNotification.count({
        where: {
          status: "FAILED",
          updatedAt: { gte: oneHourAgo },
          // `notIn` в SQL отбрасывает NULL, а сбой без кода — всё ещё сбой.
          OR: [{ failureCode: null }, { failureCode: { notIn: RECIPIENT_SIDE_FAILURES } }],
        },
      }),
      prisma.outgoingNotification.count({
        where: { status: { in: ["PENDING", "DEFERRED"] }, scheduledFor: { lte: overdueBefore } },
      }),
    ]);
    queueCheck = { pending, failedLastHour, overdue: overdue ?? 0 };
  } catch {
    // non-critical — queue stats unavailable
  }

  // Cron heartbeat
  let cronCheck: NotificationsHealthCheck["checks"]["cron"] = {
    lastRunAt: null,
    staleMin: 9999,
  };
  try {
    const source = "cron.processOutgoing";
    // Обычно хватает одной строки heartbeat; поиск по истории нужен только до
    // первого прогона крона после выкладки.
    const last =
      (await prisma.systemEvent.findFirst({ where: { id: heartbeatId(source), source } })) ??
      (await prisma.systemEvent.findFirst({ where: { source }, orderBy: { createdAt: "desc" } }));
    if (last) {
      const staleMin = Math.floor(
        (Date.now() - last.createdAt.getTime()) / 60_000
      );
      cronCheck = { lastRunAt: last.createdAt.toISOString(), staleMin };
    }
  } catch {
    // non-critical
  }

  // Гистерезис транспортных флапов (см. TELEGRAM_TRANSPORT_FLAP_STREAK):
  // серия считается только когда ВСЕ упавшие пробы упали транспортом —
  // любая ошибка API (токен отозван, бот выгнан из чата) валит health сразу.
  const probes = [
    { name: "botToken", check: botCheck },
    { name: "adminChat", check: adminChatCheck },
    { name: "ownerChat", check: ownerChatCheck },
  ];
  const failedProbes = probes.filter((p) => !p.check.ok);
  let telegramOk = failedProbes.length === 0;
  let degraded: NotificationsHealthCheck["degraded"];
  if (telegramOk) {
    await clearTransportFlapStreak();
  } else if (failedProbes.every((p) => p.check.transportError)) {
    const streak = await bumpTransportFlapStreak();
    if (streak !== null && streak < TELEGRAM_TRANSPORT_FLAP_STREAK) {
      telegramOk = true;
      degraded = {
        reason:
          `Telegram-проба не достучалась по транспорту (серия ${streak} из ${TELEGRAM_TRANSPORT_FLAP_STREAK}) — ` +
          "кратковременный обрыв VPS → api.telegram.org, терпим",
        flapStreak: streak,
        failedProbes: failedProbes.map((p) => p.name),
      };
    }
  }

  if ((queueCheck.overdue ?? 0) > 0 && cronCheck.staleMin >= OUTGOING_CRON_STALE_MINUTES) {
    cronCheck = {
      ...cronCheck,
      ok: false,
      reason: `process-outgoing молчит ${cronCheck.lastRunAt ? `${cronCheck.staleMin} мин` : "с момента запуска"}, в очереди ${queueCheck.overdue} просроченных`,
    };
  }
  const cronOk = cronCheck.ok !== false;

  const ok = telegramOk && queueCheck.failedLastHour === 0 && cronOk;

  return {
    ok,
    ...(degraded ? { degraded } : {}),
    checks: {
      botToken: botCheck,
      adminChat: adminChatCheck,
      ownerChat: ownerChatCheck,
      queue: queueCheck,
      cron: cronCheck,
    },
  };
}
