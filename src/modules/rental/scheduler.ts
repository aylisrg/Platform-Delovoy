import { prisma } from "@/lib/db";
import { sendTelegramAlert } from "@/lib/telegram-alert";
import { escapeHtml } from "@/lib/telegram/escape";
import type { RentalNotificationSettings } from "@prisma/client";
import { getOrCreateSettings, logEmail, sendAutoReminder } from "./notifications";
import { PARK_SLUGS, toParkSlug, type ParkSlug } from "./parks";
import type { PaymentWithContract } from "./notifications";
import { formatDateRu, formatMoney } from "./template-engine";
import { logEvent } from "@/lib/logger";
import { EVENT_SOURCES } from "@/lib/event-sources";

export type ReminderStats = {
  scanned: number;
  sent: number;
  skipped: number;
  failed: number;
};

export type EscalationStats = {
  scanned: number;
  tasksCreated: number;
  telegramSent: number;
  failed: number;
};

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

function endOfUtcDay(d: Date): Date {
  return new Date(
    Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59, 999)
  );
}

function addDays(d: Date, days: number): Date {
  const r = new Date(d.getTime());
  r.setUTCDate(r.getUTCDate() + days);
  return r;
}

async function logSystemEvent(
  level: "INFO" | "WARNING" | "ERROR",
  message: string,
  metadata?: Record<string, unknown>
) {
  // logEvent уже перехватывает свои собственные ошибки (console-fallback) —
  // отдельный try/catch тут больше не нужен.
  await logEvent(level, EVENT_SOURCES.RENTAL_SCHEDULER, message, metadata);
}

/**
 * T-N: send pre-reminder for payments whose dueDate falls within the next preReminderDays.
 * Idempotent via `firstReminderSentAt IS NULL` filter.
 * Берёт платежи только того парка, чьи настройки (реквизиты, отправитель) переданы.
 */
export async function sendPreReminders(
  settings: RentalNotificationSettings,
  now: Date = new Date()
): Promise<ReminderStats> {
  const stats: ReminderStats = { scanned: 0, sent: 0, skipped: 0, failed: 0 };
  const today = startOfUtcDay(now);
  const target = endOfUtcDay(addDays(today, settings.preReminderDays));

  const payments = (await prisma.rentalPayment.findMany({
    where: {
      paidAt: null,
      firstReminderSentAt: null,
      dueDate: { gte: today, lte: target },
      contract: { parkSlug: settings.parkSlug, status: { in: ["ACTIVE", "EXPIRING"] } },
    },
    include: {
      contract: { include: { tenant: true, office: true } },
    },
  })) as PaymentWithContract[];

  stats.scanned = payments.length;

  for (const payment of payments) {
    try {
      const result = await sendAutoReminder({
        payment,
        templateKey: "rental.payment_reminder_pre",
        type: "PAYMENT_PRE_REMINDER",
        settings,
      });
      if (result.outcome === "SENT") {
        await prisma.rentalPayment.update({
          where: { id: payment.id },
          data: { firstReminderSentAt: new Date() },
        });
        stats.sent++;
      } else {
        stats.skipped++;
        if (result.outcome === "TEMPLATE_INACTIVE") {
          await logSystemEvent("WARNING", "template_inactive", {
            paymentId: payment.id,
            templateKey: "rental.payment_reminder_pre",
          });
        } else if (result.outcome === "NO_RECIPIENT") {
          await logSystemEvent("WARNING", "tenant_no_email", {
            paymentId: payment.id,
            tenantId: payment.contract.tenantId,
          });
        }
      }
    } catch (err) {
      stats.failed++;
      await logSystemEvent("ERROR", "pre-reminder failed", {
        paymentId: payment.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return stats;
}

/**
 * T=0: send due-date reminder on the day of payment for still-unpaid payments.
 */
export async function sendDueReminders(
  settings: RentalNotificationSettings,
  now: Date = new Date()
): Promise<ReminderStats> {
  const stats: ReminderStats = { scanned: 0, sent: 0, skipped: 0, failed: 0 };
  const today = startOfUtcDay(now);
  const tomorrow = endOfUtcDay(today);

  const payments = (await prisma.rentalPayment.findMany({
    where: {
      paidAt: null,
      dueDateReminderSentAt: null,
      dueDate: { gte: today, lte: tomorrow },
      contract: { parkSlug: settings.parkSlug, status: { in: ["ACTIVE", "EXPIRING"] } },
    },
    include: { contract: { include: { tenant: true, office: true } } },
  })) as PaymentWithContract[];

  stats.scanned = payments.length;

  for (const payment of payments) {
    try {
      const result = await sendAutoReminder({
        payment,
        templateKey: "rental.payment_reminder_due",
        type: "PAYMENT_DUE_REMINDER",
        settings,
      });
      if (result.outcome === "SENT") {
        await prisma.rentalPayment.update({
          where: { id: payment.id },
          data: { dueDateReminderSentAt: new Date() },
        });
        stats.sent++;
      } else {
        stats.skipped++;
        if (result.outcome === "TEMPLATE_INACTIVE") {
          await logSystemEvent("WARNING", "template_inactive", {
            paymentId: payment.id,
            templateKey: "rental.payment_reminder_due",
          });
        } else if (result.outcome === "NO_RECIPIENT") {
          await logSystemEvent("WARNING", "tenant_no_email", {
            paymentId: payment.id,
            tenantId: payment.contract.tenantId,
          });
        }
      }
    } catch (err) {
      stats.failed++;
      await logSystemEvent("ERROR", "due-reminder failed", {
        paymentId: payment.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return stats;
}

/**
 * T+M: for payments overdue by M+ days, create a ManagerTask + Telegram alert.
 * Idempotent via the ManagerTask @@unique([type, contractId, periodYear, periodMonth]).
 */
export async function escalateOverdue(
  settings: RentalNotificationSettings,
  now: Date = new Date()
): Promise<EscalationStats> {
  const stats: EscalationStats = { scanned: 0, tasksCreated: 0, telegramSent: 0, failed: 0 };
  const parkSlug = toParkSlug(settings.parkSlug);
  const today = startOfUtcDay(now);
  const threshold = addDays(today, -settings.escalationDaysAfter);

  const payments = (await prisma.rentalPayment.findMany({
    where: {
      paidAt: null,
      escalatedAt: null,
      dueDate: { lte: threshold },
      contract: { parkSlug: settings.parkSlug, status: { in: ["ACTIVE", "EXPIRING"] } },
    },
    include: { contract: { include: { tenant: true, office: true } } },
  })) as PaymentWithContract[];

  stats.scanned = payments.length;

  for (const payment of payments) {
    try {
      const overdueDays = Math.max(
        0,
        Math.floor((today.getTime() - payment.dueDate.getTime()) / (24 * 60 * 60 * 1000))
      );

      const title = `Просрочка: ${payment.contract.tenant.companyName}, офис №${payment.contract.office.number}, ${overdueDays} дн.`;
      const description = [
        `Арендатор: ${payment.contract.tenant.companyName}`,
        payment.contract.tenant.contactName
          ? `Контакт: ${payment.contract.tenant.contactName}`
          : null,
        payment.contract.tenant.phone ? `Телефон: ${payment.contract.tenant.phone}` : null,
        `Офис: №${payment.contract.office.number} (корп. ${payment.contract.office.building}, этаж ${payment.contract.office.floor})`,
        `Договор: №${payment.contract.contractNumber ?? "б/н"}`,
        `Срок: ${formatDateRu(payment.dueDate)} (${overdueDays} дн. просрочки)`,
        `Сумма: ${formatMoney(Number(payment.amount), payment.currency)}`,
      ]
        .filter(Boolean)
        .join("\n");

      try {
        await prisma.managerTask.create({
          data: {
            type: "OVERDUE_PAYMENT",
            moduleSlug: parkSlug === "nedelovoy" ? "nedelovoy" : "rental",
            parkSlug,
            status: "OPEN",
            title,
            description,
            contractId: payment.contractId,
            tenantId: payment.contract.tenantId,
            paymentId: payment.id,
            periodYear: payment.periodYear,
            periodMonth: payment.periodMonth,
            dueDate: new Date(),
          },
        });
        stats.tasksCreated++;
      } catch (err: unknown) {
        // P2002 = unique constraint (task already exists)
        if (isUniqueViolation(err)) {
          // task already created — still mark escalatedAt below
        } else {
          throw err;
        }
      }

      if (settings.escalationTelegramEnabled) {
        // Общий чат администраторов — только для «Делового»: «НеДеловой» закрыт
        // от тех, у кого нет к нему доступа, а здесь арендатор и сумма.
        const chatId =
          settings.escalationTelegramChatId ??
          (parkSlug === "delovoy" ? process.env.TELEGRAM_ADMIN_CHAT_ID : undefined);
        if (chatId) {
          const alertMessage = [
            `🚨 <b>Просрочка оплаты аренды</b>`,
            ``,
            `Арендатор: <b>${escapeHtml(payment.contract.tenant.companyName)}</b>`,
            `Офис: №${escapeHtml(payment.contract.office.number)} (корп. ${payment.contract.office.building}, эт. ${payment.contract.office.floor})`,
            `Срок: ${formatDateRu(payment.dueDate)} (<b>${overdueDays} дн. просрочки</b>)`,
            `Сумма: ${escapeHtml(formatMoney(Number(payment.amount), payment.currency))}`,
            ``,
            `<i>Менеджеру: дойти ногами и забрать оплату.</i>`,
          ].join("\n");
          const ok = await sendTelegramAlert(alertMessage, { chatId });
          if (ok) stats.telegramSent++;
        }
      }

      await logSystemEvent("WARNING", "rental.payment.overdue", {
        contractId: payment.contractId,
        paymentId: payment.id,
        overdueDays,
      });

      await logEmail({
        parkSlug,
        type: "ESCALATION_INTERNAL",
        to: [],
        subject: title,
        tenantId: payment.contract.tenantId,
        contractId: payment.contractId,
        paymentId: payment.id,
        periodYear: payment.periodYear,
        periodMonth: payment.periodMonth,
        status: "SENT",
      });

      await prisma.rentalPayment.update({
        where: { id: payment.id },
        data: { escalatedAt: new Date() },
      });
    } catch (err) {
      stats.failed++;
      await logSystemEvent("ERROR", "escalation failed", {
        paymentId: payment.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return stats;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export type ParkRunReport = {
  skipped?: string;
  pre?: ReminderStats;
  due?: ReminderStats;
  escalate?: EscalationStats;
};

export type RunReport = Record<ParkSlug, ParkRunReport>;

async function runForPark(parkSlug: ParkSlug, now: Date): Promise<ParkRunReport> {
  const settings = await getOrCreateSettings(parkSlug);
  if (!settings.autoSendEnabled) {
    return { skipped: "auto-send disabled" };
  }
  const [pre, due, escalate] = await Promise.all([
    sendPreReminders(settings, now),
    sendDueReminders(settings, now),
    escalateOverdue(settings, now),
  ]);
  return { pre, due, escalate };
}

/** Каждый парк живёт по своим настройкам: выключенный не задевает соседний. */
export async function runRentalPaymentReminders(now: Date = new Date()): Promise<RunReport> {
  const [delovoy, nedelovoy] = await Promise.all(PARK_SLUGS.map((slug) => runForPark(slug, now)));
  return { delovoy, nedelovoy };
}
