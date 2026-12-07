import { prisma } from "@/lib/db";
import { isStaging } from "@/lib/staging-guard";
import { sendTelegramMessageOnce } from "@/lib/telegram/client";
import { getBusinessViewer } from "@/modules/analytics/business-access";
import { businessTelegramReady } from "@/modules/analytics/business-reports";
import { loadEffectivePreference } from "./dispatch/preferences";
import { isInQuietHours } from "./dispatch/quiet-hours";
import { RELEASE_EVENT_TYPE } from "./release-notify";

const campaign = "miniapp-business-overview-v1";
const origin = "https://delovoy-park.ru";
const announcement = [
  "На главной Mini App появился раздел «Бизнес парка».",
  "Посмотрите, сколько денег поступило по беседкам, Плей Парку и кафе. Отдельно видна выручка по завершённым арендам беседок.",
  "По умолчанию открыт прошлый месяц. Выберите 7 или 30 дней и переключите график на брони или заказы, чтобы сравнить спрос с предыдущим периодом.",
].join("\n\n");

// Freeze the launch audience and its per-user work in the same transaction.
// A redeploy or overlapping cron cannot extend the audience or recreate rows.
async function registerLaunch() {
  await prisma.$transaction(async tx => {
    const inserted = await tx.releaseAnnouncement.createMany({
      data: { version: campaign, commitSha: process.env.BUILD_GIT_SHA ?? "unknown", releaseNotes: announcement, source: "business-home:open" },
      skipDuplicates: true,
    });
    if (!inserted.count) return;
    const users = await tx.user.findMany({
      where: {
        mergedIntoUserId: null, telegramId: { not: null },
        OR: [{ role: "SUPERADMIN" }, { role: "ADMIN", adminPermissions: { some: { section: "analytics" } } }],
        notificationEventPrefs: { none: { eventType: RELEASE_EVENT_TYPE, enabled: false } },
      },
      select: { id: true },
    });
    if (users.length) await tx.notificationLog.createMany({
      data: users.map(({ id }) => ({
        id: `${campaign}:${id}`, userId: id, channel: "TELEGRAM" as const, eventType: RELEASE_EVENT_TYPE,
        moduleSlug: "analytics", entityId: campaign, recipient: "self", message: "ready", status: "PENDING" as const,
      })),
    });
  });
}

async function notifyRecipient(id: string, userId: string | null, now: Date) {
  const ready = { id, status: "PENDING" as const, message: "ready" };
  const viewer = userId ? await getBusinessViewer(userId) : null;
  if (!viewer?.telegramId || !await businessTelegramReady(viewer)) {
    await prisma.notificationLog.updateMany({ where: ready, data: { status: "SKIPPED", error: "ACCESS_OR_TELEGRAM_UNAVAILABLE" } });
    return;
  }
  const [pref, channel] = await Promise.all([
    loadEffectivePreference(viewer.id, RELEASE_EVENT_TYPE),
    prisma.userNotificationChannel.findFirst({
      where: { userId: viewer.id, kind: "TELEGRAM", address: viewer.telegramId }, select: { isActive: true },
    }),
  ]);
  if (!pref.enabled || channel?.isActive === false || (pref.channelKinds.length && !pref.channelKinds.includes("TELEGRAM"))) {
    await prisma.notificationLog.updateMany({ where: ready, data: { status: "SKIPPED", error: "PREFERENCE_DISABLED" } });
    return;
  }
  if ((pref.dndUntil && pref.dndUntil > now) || isInQuietHours(now, {
    from: pref.quietHoursFrom, to: pref.quietHoursTo, timezone: pref.timezone, weekdaysOnly: pref.quietWeekdaysOnly,
  })) return;

  const claim = await prisma.notificationLog.updateMany({ where: ready, data: { message: "sending" } });
  if (!claim.count) return;
  const result = await sendTelegramMessageOnce({
    chat_id: viewer.telegramId, text: announcement,
    reply_markup: { inline_keyboard: [[{ text: "Открыть Бизнес парка", web_app: { url: `${origin}/webapp` } }]] },
  }).catch(() => null);
  const receipt = result?.ok ? result.result?.message_id : undefined;
  if (typeof receipt === "number" && Number.isSafeInteger(receipt) && receipt > 0) {
    await prisma.notificationLog.update({ where: { id }, data: { status: "SENT", sentAt: new Date(), message: `receipt:${receipt}`, error: null } });
  } else if (result && !result.ok && (result.status === 429 || result.notSubmitted)) {
    // Route probe or connection failed before submission, or Telegram rate-limited the send.
    await prisma.notificationLog.update({ where: { id }, data: { message: "ready", error: result.status === 429 ? "RATE_LIMITED" : "NOT_SUBMITTED" } });
  } else {
    const unknown = !result || result.ok || result.transportError || (result.status ?? 0) >= 500;
    await prisma.notificationLog.update({ where: { id }, data: {
      status: unknown ? "PENDING" : "FAILED", message: unknown ? "delivery unknown" : "rejected",
      error: result?.status ? `HTTP_${result.status}` : "NO_RECEIPT",
    } });
  }
}

export async function processBusinessOverviewAnnouncement(now = new Date()) {
  // The host cron calls the live site's active slot only after traffic switches.
  if (process.env.NODE_ENV !== "production" || process.env.NEXTAUTH_URL !== origin || isStaging() || !process.env.TELEGRAM_BOT_TOKEN) return;
  const stored = await prisma.releaseAnnouncement.findUnique({ where: { version: campaign }, select: { source: true } });
  if (stored?.source === "business-home:closed" || stored?.source === "business-home:recovery-closed") return;
  if (stored?.source === "business-home:retry-requested") {
    // A manual recovery can re-arm only original ambiguous deliveries, once per launch.
    await prisma.$transaction(async tx => {
      const claimed = await tx.releaseAnnouncement.updateMany({
        where: { version: campaign, source: "business-home:retry-requested" }, data: { source: "business-home:recovery" },
      });
      if (claimed.count) await tx.notificationLog.updateMany({
        where: { entityId: campaign, eventType: RELEASE_EVENT_TYPE, moduleSlug: "analytics", channel: "TELEGRAM",
          status: "PENDING", message: "delivery unknown", sentAt: null, error: null },
        data: { message: "ready", error: "RECOVERY_REQUESTED" },
      });
    });
  }
  if (!stored) await registerLaunch();

  const ready = await prisma.notificationLog.findMany({
    where: { entityId: campaign, eventType: RELEASE_EVENT_TYPE, status: "PENDING", message: "ready" },
    select: { id: true, userId: true },
  });
  for (const row of ready) {
    try {
      await notifyRecipient(row.id, row.userId, now);
    } catch {
      console.error("[Scheduler] Business overview announcement recipient processing failed");
    }
  }
  if (!ready.length) {
    // An ambiguous send stays visible for review until a receipt or an explicit recovery.
    const outstanding = await prisma.notificationLog.count({
      where: { entityId: campaign, status: "PENDING", message: { in: ["ready", "sending", "delivery unknown"] } },
    });
    const recovering = stored?.source === "business-home:recovery" || stored?.source === "business-home:retry-requested";
    if (!outstanding) await prisma.releaseAnnouncement.updateMany({
      where: { version: campaign, source: recovering ? "business-home:recovery" : "business-home:open" },
      data: { source: recovering ? "business-home:recovery-closed" : "business-home:closed" },
    });
  }
}
