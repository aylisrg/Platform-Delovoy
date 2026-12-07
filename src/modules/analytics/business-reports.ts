import { prisma } from "@/lib/db";
import { sendTelegramMessageOnce } from "@/lib/telegram/client";
import { computeBotStatus } from "@/modules/telegram-link/bot-contact";
import { resolveStaffRouting } from "@/modules/notifications/audience";
import { getBusinessViewer } from "./business-access";
import { businessDay, getBusinessReport } from "./business-service";
import { previousBusinessMonth } from "./business-dates";
import type { BusinessMoney, BusinessPreference, BusinessReport } from "./business-types";

export const BUSINESS_WEEKLY_EVENT = "analytics.business_weekly";
export const BUSINESS_MONTHLY_EVENT = "analytics.business_monthly";
const BUSINESS_TEST_EVENT = "analytics.business_test";
const RETRY_SAFE = "TELEGRAM_NOT_SUBMITTED";
const DAY_MS = 86_400_000;
const SCHEDULE = "Понедельник после 09:00 МСК, за предыдущие понедельник–воскресенье";
const PRIVATE_TELEGRAM_ID = /^[1-9]\d{0,19}$/;

export class BusinessReportError extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string) {
    super(message);
    this.name = "BusinessReportError";
  }
}

type DeliveryResult = { sent: boolean; status: string; messageId?: number };
type Viewer = NonNullable<Awaited<ReturnType<typeof getBusinessViewer>>>;

/**
 * Subscribed = the same resolver the Notification Center uses: an explicit
 * row wins; without one the report is on for current SUPERADMIN and ADMIN with
 * analytics access (catalog `defaultEnabled: "admins"`, owner 2026-11-09). Financial
 * access is still re-checked separately by getBusinessViewer.
 */
async function isSubscribed(userId: string, eventType = BUSINESS_WEEKLY_EVENT): Promise<boolean> {
  const routing = await resolveStaffRouting({ eventType, moduleSlug: null, userIds: [userId] });
  return routing.recipients.length > 0;
}

async function requireViewer(userId: string): Promise<Viewer> {
  const viewer = await getBusinessViewer(userId);
  if (!viewer) throw new BusinessReportError("FORBIDDEN", 403, "Нет доступа к бизнес-аналитике");
  return viewer;
}

export async function businessTelegramReady(viewer: Viewer): Promise<boolean> {
  if (!process.env.TELEGRAM_BOT_TOKEN || !viewer.telegramId || !PRIVATE_TELEGRAM_ID.test(viewer.telegramId)) return false;
  const contact = await prisma.telegramBotContact.findUnique({ where: { telegramId: viewer.telegramId } });
  return computeBotStatus(viewer.telegramId, contact, null).state === "STARTED";
}

/** Monday marking the end of the last fully completed calendar week in Moscow. */
export function weeklyReportAnchor(now = new Date(), requireDue = true): Date | null {
  const local = new Date(now.getTime() + 3 * 3_600_000);
  const weekday = (local.getUTCDay() + 6) % 7;
  if (requireDue && weekday === 0 && local.getUTCHours() < 9) return null;
  const midnight = new Date(`${businessDay(now)}T00:00:00+03:00`);
  return new Date(midnight.getTime() - weekday * DAY_MS);
}

export async function getBusinessPreference(userId: string): Promise<BusinessPreference> {
  const viewer = await requireViewer(userId);
  const [enabled, last, ready] = await Promise.all([
    isSubscribed(userId),
    prisma.notificationLog.findFirst({
      where: { userId, eventType: { in: [BUSINESS_WEEKLY_EVENT, BUSINESS_TEST_EVENT] } },
      orderBy: { createdAt: "desc" },
      select: { status: true, error: true, createdAt: true, sentAt: true },
    }),
    businessTelegramReady(viewer),
  ]);
  return {
    enabled,
    timezone: "Europe/Moscow",
    schedule: SCHEDULE,
    telegramReady: ready,
    lastDelivery: last ? { status: deliveryStatus(last), createdAt: last.createdAt.toISOString(), sentAt: last.sentAt?.toISOString() ?? null } : null,
  };
}

export async function setBusinessPreference(userId: string, enabled: boolean): Promise<BusinessPreference> {
  const viewer = await requireViewer(userId);
  if (enabled && !await businessTelegramReady(viewer)) {
    throw new BusinessReportError("TELEGRAM_NOT_READY", 409, "Привяжите личный Telegram и запустите бота");
  }
  await prisma.$transaction(async tx => {
    const data = { enabled, channelKinds: ["TELEGRAM" as const], timezone: "Europe/Moscow", updatedByUserId: userId, updatedVia: "miniapp" };
    await tx.notificationEventPreference.upsert({
      where: { userId_eventType: { userId, eventType: BUSINESS_WEEKLY_EVENT } },
      create: { userId, eventType: BUSINESS_WEEKLY_EVENT, ...data },
      update: data,
    });
    await tx.auditLog.create({ data: {
      userId, action: "analytics.business_subscription.updated", entity: "NotificationEventPreference", entityId: BUSINESS_WEEKLY_EVENT,
      metadata: { enabled, timezone: "Europe/Moscow" },
    } });
  });
  return getBusinessPreference(userId);
}

const currency = (value: number) => `${value.toLocaleString("ru-RU", { maximumFractionDigits: 2 })} ₽`;

/** No customer names/identifiers, advertising-office figures or unproven profit. */
export function buildBusinessReportMessage(report: BusinessReport, test = false): string {
  const difference = report.totals.net - report.previous.net;
  const lines = report.lines.map(line => `${line.label}: ${currency(line.net)} нетто · ${line.bookings || line.orders} ${line.slug === "cafe" ? "заказов" : "броней"}`);
  return [
    test ? "📊 ТЕСТ · Бизнес-аналитика Делового" : "📊 Бизнес-аналитика Делового",
    `${report.period.from} — ${report.period.to} · МСК`,
    "",
    `Учтённые поступления: ${currency(report.totals.receipts)}`,
    `Возвраты: ${currency(report.totals.refunds)}`,
    `Корректировки: ${currency(report.totals.adjustments)}`,
    `Нетто: ${currency(report.totals.net)}`,
    `К предыдущей неделе: ${difference > 0 ? "+" : ""}${currency(difference)}`,
    "",
    ...lines,
    "",
    "По финансовой книге; учёт частичный. Ручные абонементы, авансы и заказы без проводки могут отсутствовать. Офисы исключены. Это не прибыль и не вся выручка.",
    `Проверить записи: исключено ${report.quality.excludedLedgerRows}, дублей ${report.quality.duplicateLedgerRows}.`,
    `Сформировано: ${new Date(report.generatedAt).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })} МСК.`,
    test ? "Тест не включает недельную подписку. Управление — в Mini App." : "Подписку можно выключить в Mini App.",
  ].join("\n");
}

function monthlyMoney(money: BusinessMoney): string[] {
  return [
    `Поступления по книге — ${currency(money.receipts)}`,
    `Наличными — ${currency(money.cash)}, терминал — ${currency(money.card)}, онлайн — ${currency(money.online)} (с учётом корректировок)`,
    `Возвраты — ${currency(money.refunds)}, корректировки — ${currency(money.adjustments)}`,
    `Нетто — ${currency(money.net)}`,
  ];
}

function monthlyMessage(report: BusinessReport): string {
  const gazebos = report.lines.find(line => line.slug === "gazebos");
  if (!gazebos) throw new Error("Missing gazebo report");
  return [
    "Деловой · Предварительные итоги месяца",
    `${report.period.from} — ${report.period.to} · МСК`,
    "",
    `Беседки · броней ${gazebos.bookings}, завершено ${gazebos.completed}, отменено ${gazebos.cancelled}`,
    ...monthlyMoney(gazebos),
    "",
    "Всего по беседкам, Плей Парку и кафе",
    ...monthlyMoney(report.totals),
    "",
    `Онлайн-оплаты беседок без кассовой проводки — ${currency(report.quality.gazeboUnpostedOnline)}.`,
    "Полная сумма расхождений уточняется по кассе, терминалу и реестру ЮKassa.",
  ].join("\n");
}

function deliveryStatus(log: { status: string; error?: string | null }) {
  if (log.status !== "PENDING") return log.status;
  return log.error === RETRY_SAFE ? "RETRYABLE" : "UNKNOWN";
}

function existingResult(log: { status: string; message: string; error?: string | null } | null): DeliveryResult {
  if (!log) return { sent: false, status: "UNKNOWN" };
  if (log.status !== "SENT") return { sent: false, status: deliveryStatus(log) };
  // Only a provider message number is persisted, never the financial payload.
  const match = /^business-report receipt:(\d+)$/.exec(log.message);
  return { sent: true, status: "SENT", ...(match ? { messageId: Number(match[1]) } : {}) };
}

async function finishDelivery(id: string, userId: string, status: "SENT" | "FAILED" | "SKIPPED" | "PENDING", reason: string | null, messageId?: number): Promise<void> {
  await prisma.$transaction(async tx => {
    await tx.notificationLog.update({ where: { id }, data: {
      status, error: reason,
      ...(status === "SENT" ? { sentAt: new Date(), message: `business-report receipt:${messageId}` } : {}),
    } });
    await tx.auditLog.create({ data: {
      userId, action: "analytics.business_report.delivery", entity: "NotificationLog", entityId: id,
      metadata: { status, reason, ...(messageId ? { messageId } : {}) },
    } });
  });
}

async function deliver(userId: string, claimId: string, report: BusinessReport, eventType: string, retry: boolean): Promise<DeliveryResult> {
  const test = eventType === BUSINESS_TEST_EVENT;
  const monthly = eventType === BUSINESS_MONTHLY_EVENT;
  try {
    const claimed = await prisma.$transaction(async tx => {
      if (retry) {
        const updated = await tx.notificationLog.updateMany({
          where: { id: claimId, status: "PENDING", error: RETRY_SAFE, sentAt: null },
          data: { error: null },
        });
        if (!updated.count) return false;
      } else {
        await tx.notificationLog.create({ data: {
          id: claimId, userId, channel: "TELEGRAM", eventType, moduleSlug: "analytics", entityId: report.period.to,
          recipient: "self", message: "business-report pending", status: "PENDING",
        } });
      }
      await tx.auditLog.create({ data: {
        userId, action: "analytics.business_report.claimed", entity: "NotificationLog", entityId: claimId,
        metadata: { eventType, from: report.period.from, to: report.period.to },
      } });
      return true;
    });
    if (!claimed) return existingResult(await prisma.notificationLog.findUnique({ where: { id: claimId }, select: { status: true, message: true, error: true } }));
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "P2002") {
      return existingResult(await prisma.notificationLog.findUnique({ where: { id: claimId }, select: { status: true, message: true, error: true } }));
    }
    throw error;
  }

  // Last authorization check is after aggregation and durable claim. Neither a
  // stale role nor a pre-existing subscription is authority to send numbers.
  const viewer = await getBusinessViewer(userId);
  if (!viewer || (!test && !await isSubscribed(userId, eventType))) {
    await finishDelivery(claimId, userId, "SKIPPED", "ACCESS_OR_SUBSCRIPTION_REVOKED");
    return { sent: false, status: "SKIPPED" };
  }
  if (!await businessTelegramReady(viewer)) {
    await finishDelivery(claimId, userId, "SKIPPED", "TELEGRAM_NOT_READY");
    return { sent: false, status: "TELEGRAM_NOT_READY" };
  }
  // Links lead to an authenticated page, never to public report attachments.
  const query = monthly
    ? `period=custom&from=${report.period.from}&to=${report.period.to}&granularity=month`
    : `period=7d&weekEnding=${report.period.to}`;
  const reportUrl = `https://delovoy-park.ru/admin/analytics/business?${query}`;
  const result = await sendTelegramMessageOnce({
    chat_id: viewer.telegramId,
    text: monthly ? monthlyMessage(report) : buildBusinessReportMessage(report, test),
    disable_web_page_preview: true,
    reply_markup: { inline_keyboard: [
      [{ text: "Открыть визуальный отчёт", url: reportUrl }],
      [monthly
        ? { text: "Настроить уведомления", web_app: { url: "https://delovoy-park.ru/webapp/notifications" } }
        : { text: "Недельная подписка", web_app: { url: "https://delovoy-park.ru/webapp/business-analytics" } }],
    ] },
  });
  const messageId = result.ok ? result.result?.message_id : undefined;
  const confirmed = typeof messageId === "number" && Number.isSafeInteger(messageId) && messageId > 0;
  // A timeout or malformed 2xx response may have delivered. Keeping the claim
  // PENDING prevents automatic retries, including retry with the same test id.
  const retrySafe = !result.ok && (result.notSubmitted || result.status === 429);
  const status = confirmed ? "SENT" : retrySafe || result.ok || result.transportError || (result.status ?? 0) >= 500 ? "PENDING" : "FAILED";
  try {
    await finishDelivery(claimId, userId, status, retrySafe ? RETRY_SAFE : status === "PENDING" ? "DELIVERY_UNKNOWN" : status === "FAILED" ? "TELEGRAM_REJECTED" : null, messageId);
  } catch {
    // The durable claim already exists; never re-send after a receipt-save error.
    return { sent: confirmed, status: confirmed ? "SENT_LOG_PENDING" : "UNKNOWN", ...(confirmed ? { messageId } : {}) };
  }
  return { sent: confirmed, status: retrySafe ? "RETRYABLE" : status === "PENDING" ? "UNKNOWN" : status, ...(confirmed ? { messageId } : {}) };
}

export async function sendBusinessTest(userId: string, requestId: string): Promise<DeliveryResult> {
  const viewer = await requireViewer(userId);
  if (!await businessTelegramReady(viewer)) throw new BusinessReportError("TELEGRAM_NOT_READY", 409, "Привяжите личный Telegram и запустите бота");
  const claimId = `business-test:${userId}:${requestId}`;
  const existing = await prisma.notificationLog.findUnique({ where: { id: claimId }, select: { status: true, message: true, error: true } });
  if (existing && deliveryStatus(existing) !== "RETRYABLE") return existingResult(existing);
  const anchor = weeklyReportAnchor(new Date(), false)!;
  const report = { ...await getBusinessReport("7d", anchor, false), generatedAt: new Date().toISOString() };
  return deliver(userId, claimId, report, BUSINESS_TEST_EVENT, !!existing);
}

/** Called by the existing five-minute notification cron; no new credentials. */
export async function processWeeklyBusinessReports(now = new Date()): Promise<{ sent: number; skipped: number; failed: number }> {
  const anchor = weeklyReportAnchor(now);
  if (!anchor) return { sent: 0, skipped: 0, failed: 0 };
  const end = businessDay(new Date(anchor.getTime() - 1));
  return processScheduledReport(BUSINESS_WEEKLY_EVENT, "business-weekly", end, now,
    () => getBusinessReport("7d", anchor, false));
}

export async function processMonthlyBusinessReports(now = new Date()) {
  const today = businessDay(now);
  const due = new Date(`${today.slice(0, 7)}-01T10:00:00+03:00`);
  if (now < due) return { sent: 0, skipped: 0, failed: 0 };
  const range = previousBusinessMonth(today);
  return processScheduledReport(BUSINESS_MONTHLY_EVENT, "business-monthly", range.to, now,
    () => getBusinessReport(range, now, false, "month"));
}

async function processScheduledReport(eventType: string, claimPrefix: string, end: string, now: Date, loadReport: () => Promise<BusinessReport>) {
  const counts = { sent: 0, skipped: 0, failed: 0 };
  if (!process.env.TELEGRAM_BOT_TOKEN) return counts;
  const routing = await resolveStaffRouting({ eventType, moduleSlug: null });
  let report: BusinessReport | null = null;
  for (const recipient of routing.recipients) {
    try {
      const userId = recipient.userId;
      const claimId = `${claimPrefix}:${userId}:${end}`;
      const existing = await prisma.notificationLog.findUnique({ where: { id: claimId }, select: { status: true, error: true } });
      if (existing && deliveryStatus(existing) !== "RETRYABLE") { counts.skipped++; continue; }
      const viewer = await getBusinessViewer(userId);
      if (!viewer || !await businessTelegramReady(viewer)) { counts.skipped++; continue; }
      report ??= { ...await loadReport(), generatedAt: now.toISOString() };
      const result = await deliver(userId, claimId, report, eventType, !!existing);
      if (result.sent) counts.sent++;
      else if (result.status === "SKIPPED" || result.status === "TELEGRAM_NOT_READY") counts.skipped++;
      else counts.failed++;
    } catch {
      // Do not log business payload, account id or provider response. Another
      // scheduler pass can retry only if no durable claim was committed.
      counts.failed++;
    }
  }
  return counts;
}
