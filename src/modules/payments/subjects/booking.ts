import type { BookingStatus, Payment, Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { formatTime } from "@/lib/format";
import { enqueueNotification } from "@/modules/notifications/queue";
import { sellAvailableBookingItems } from "@/modules/inventory/service";
import type { BookingItemSnapshot } from "@/modules/inventory/types";
import type { BookingMetadata } from "@/modules/booking/types";
import { isHiddenFromStaff, isPSParkReservation } from "@/modules/booking/payment-flow";
import { EVENT_SOURCES } from "@/lib/event-sources";
import { log } from "@/lib/logger";
import { sendTransactionalEmail } from "@/modules/notifications/channels/email";
import {
  bookingReceiptHtml,
  bookingReceiptText,
  type BookingReceiptData,
} from "@/modules/notifications/email-templates";
import { bookingNumber, manageTokenFor } from "@/modules/booking/offer";
import { buildCancellationSummary } from "@/modules/booking/cancellation-summary";

/**
 * Доменные эффекты платежей с subjectType=BOOKING.
 *
 * Сценарии разделены назначением платежа:
 * - gazebos или ps-park reservation, бронь в PENDING → 100 % предоплата: подтверждаем бронь
 *   (CONFIRMED) и списываем инвентарь — как это делает менеджер при ручном
 *   подтверждении (см. gazebos/service.ts updateBookingStatus).
 * - ps-park session bill (или уже подтверждённая бронь) → оплата счёта: только зачисляем
 *   сумму в metadata.onlinePaidAmount, статус не трогаем.
 *
 * Уведомления отправляются после коммита
 * транзакции, в after*-функциях.
 */

type Tx = Prisma.TransactionClient;

function bookingTimeStrings(booking: { date: Date; startTime: Date; endTime: Date }) {
  return {
    date: booking.date.toISOString().split("T")[0],
    startTime: formatTime(booking.startTime),
    endTime: formatTime(booking.endTime),
  };
}

/**
 * Сумма оплаты живёт в metadata брони и меняется чтением-записью, поэтому
 * оплата, отмена платежа и возврат по одной брони идут строго по очереди.
 */
async function lockBooking(tx: Tx, bookingId: string): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM "Booking" WHERE id = ${bookingId} FOR UPDATE`;
}

/** Деньги пришли, а брони уже нет: отменена, неявка или удалена. */
function isBookingGone(booking: { status: BookingStatus; deletedAt: Date | null }): boolean {
  return Boolean(booking.deletedAt) || booking.status === "CANCELLED" || booking.status === "NO_SHOW";
}

/** `bookingGone` — оплата учтена, но бронь ею не подтверждена. */
export async function onBookingPaymentSucceeded(
  tx: Tx,
  payment: Payment
): Promise<{ bookingGone: boolean }> {
  const psReservation = isPSParkReservation(payment);
  // Read the latest status/credit after any concurrent cancellation or move.
  // Payment CAS already serializes repeated success; this lock also serializes
  // booking writers so a lost status CAS cannot drop the accepted prepayment.
  await lockBooking(tx, payment.subjectId);
  const booking = await tx.booking.findUnique({ where: { id: payment.subjectId } });
  if (!booking) {
    // eslint-disable-next-line no-restricted-syntax -- атомарная запись внутри $transaction, logger.ts вне её недопустим
    await tx.systemEvent.create({
      data: {
        level: "ERROR",
        source: EVENT_SOURCES.PAYMENTS,
        message: "Оплата получена, но бронь не найдена",
        metadata: { paymentId: payment.id, bookingId: payment.subjectId },
      },
    });
    return { bookingGone: false };
  }

  const metadata = (booking.metadata as Record<string, unknown> | null) ?? {};
  if (psReservation && (!isPSParkReservation(booking) || !booking.acceptedOfferAt ||
      Number(metadata.totalPrice) !== Number(payment.amount))) {
    throw new Error("PS Park reservation payment does not match booking");
  }
  const prevOnline = Number((metadata.onlinePaidAmount as string | undefined) ?? 0);
  const newMetadata = {
    ...metadata,
    onlinePaidAmount: (prevOnline + Number(payment.amount)).toFixed(2),
    paymentId: payment.id,
  };

  // Удалённую бронь поздняя оплата не воскрешает: её времени в расписании нет.
  if ((booking.moduleSlug === "gazebos" || psReservation) && booking.status === "PENDING" && !booking.deletedAt) {
    const res = await tx.booking.updateMany({
      where: { id: booking.id, status: "PENDING" },
      data: { status: "CONFIRMED", metadata: newMetadata as Prisma.InputJsonValue },
    });
    if (res.count > 0) {
      // Инвентарь списывается при подтверждении — тот же контракт, что и при
      // ручном CONFIRMED менеджером.
      const items = (metadata.items ?? []) as BookingItemSnapshot[];
      if (items.length > 0) {
        // Нехватка товара не должна отменять приём оплаты: деньги уже у ЮKassa,
        // а бронь без записи об оплате закрылась бы как неоплаченная.
        const itemsShort = await sellAvailableBookingItems(tx, booking.id, booking.moduleSlug, items, "system");
        if (itemsShort.length > 0) {
          await tx.booking.update({
            where: { id: booking.id },
            data: {
              metadata: {
                ...newMetadata,
                items: items.filter((item) => !itemsShort.includes(item)),
                itemsShort,
              } as unknown as Prisma.InputJsonValue,
            },
          });
        }
      }
    }
  } else {
    await tx.booking.update({
      where: { id: booking.id },
      data: { metadata: newMetadata as Prisma.InputJsonValue },
    });
  }

  await tx.financialTransaction.create({
    data: {
      moduleSlug: booking.moduleSlug,
      type: "ONLINE_PAYMENT",
      bookingId: booking.id,
      totalAmount: payment.amount,
      cashAmount: 0,
      cardAmount: 0,
      performedById: "system",
      performedByName: "ЮKassa (онлайн)",
      description: payment.description,
      metadata: {
        paymentId: payment.id,
        provider: payment.provider,
        providerPaymentId: payment.providerPaymentId,
      },
    },
  });
  return { bookingGone: isBookingGone(booking) };
}

export async function afterBookingPaymentSucceeded(payment: Payment): Promise<void> {
  const booking = await prisma.booking.findUnique({ where: { id: payment.subjectId } });
  if (!booking) return;
  const gone = isBookingGone(booking);
  if (booking.moduleSlug === "gazebos" && gone) {
    // Деньги приняты, а брони нет. Возврат — решение персонала, поэтому
    // сигнал уходит в Telegram; «бронь оплачена, ждём гостей» было бы неправдой.
    await log.critical(
      EVENT_SOURCES.PAYMENTS,
      `Оплачена отменённая или удалённая бронь беседки — свяжитесь с клиентом и верните деньги. Платёж ${payment.id}, бронь ${booking.id}`,
      { bookingId: booking.id, paymentId: payment.id }
    );
    return;
  }
  if (isPSParkReservation(payment) && gone) {
    // Слот уже освобождён. Оплата учтена; администратор согласует перенос
    // на свободное время. Автоматический возврат для reservation не запускаем.
    await log.error(EVENT_SOURCES.PAYMENTS, "Оплата Плей Парка поступила после отмены — требуется сверка и перенос", {
      bookingId: booking.id, paymentId: payment.id,
    });
  }
  const resource = await prisma.resource.findUnique({
    where: { id: booking.resourceId },
    select: { name: true },
  });
  const times = bookingTimeStrings(booking);
  const psReservation = isPSParkReservation(payment);

  const confirmed = booking.status === "CONFIRMED" && !gone;

  const itemsShort = ((booking.metadata as BookingMetadata | null)?.itemsShort ?? []) as BookingItemSnapshot[];
  if (confirmed && itemsShort.length > 0) {
    await log.error(
      EVENT_SOURCES.PAYMENTS,
      `Бронь оплачена, но товара нет на складе: ${itemsShort.map((i) => `${i.skuName} × ${i.quantity}`).join(", ")}. Докупите или верните гостю разницу. Бронь ${booking.id}`,
      { bookingId: booking.id, paymentId: payment.id },
    );
  }

  if ((booking.moduleSlug === "gazebos" || psReservation) && confirmed) {
    // Клиенту с учётной записью — «Бронирование подтверждено» (DM).
    // Предоплата ps-park участвует; оплата менеджерского счёта сюда не попадает.
    enqueueNotification({
      type: "booking.confirmed",
      moduleSlug: booking.moduleSlug,
      entityId: booking.id,
      userId: booking.userId ?? undefined,
      actor: "admin",
      data: { resourceName: resource?.name || "", ...times },
    });

    // Бронь с сайта до оплаты персоналу не показывалась (gazebos
    // createBooking). Общий чат узнаёт о ней из payment.succeeded, а лично
    // подписавшиеся на «Новую бронь» получают её сейчас — уже оплаченной.
    // Без userId: клиенту это событие не адресовано.
    if ((booking.metadata as BookingMetadata | null)?.paymentFlow === "online") {
      enqueueNotification({
        type: "booking.created",
        moduleSlug: booking.moduleSlug,
        entityId: booking.id,
        actor: "client",
        staffAudience: "personal",
        data: { resourceName: resource?.name || "", ...times, paymentFlow: "online", paid: true },
      });
    }
  }

  if ((booking.moduleSlug === "gazebos" || psReservation) && confirmed) {
    try {
      const moduleSlug = psReservation ? "ps-park" : "gazebos";
      await sendBookingReceipt(payment, booking, resource?.name ?? (psReservation ? "Игровой стол" : "Беседка"), times, moduleSlug);
    } catch (err) {
      // Деньги приняты, бронь подтверждена — несостоявшееся письмо это
      // инцидент, а не повод ронять обработку платежа.
      await log.error(EVENT_SOURCES.PAYMENTS, "Подтверждение бронирования не отправлено", {
        bookingId: booking.id,
        paymentId: payment.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Канал-only событие «бронь оплачена» — для обоих модулей. Заменяет
  // premature booking.created в выделенном Telegram-канале: шлётся строго
  // после успешной онлайн-оплаты и несёт ссылку на бронь в админке
  // (adminUrl строится в renderChannelMessage по moduleSlug + bookingId).
  enqueueNotification({
    type: "booking.paid",
    moduleSlug: booking.moduleSlug,
    entityId: booking.id,
    userId: booking.userId ?? undefined,
    actor: "admin",
    data: {
      resourceName: resource?.name || "",
      ...times,
      clientName: booking.clientName || "",
      amount: Number(payment.amount).toLocaleString("ru-RU", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
      bookingId: booking.id,
      ...(psReservation && { paymentPurpose: "reservation", bookingStatus: booking.deletedAt ? "CANCELLED" : booking.status }),
    },
  });
}

/**
 * Письмо-подтверждение бронирования (ТЗ §7).
 *
 * Шлётся напрямую, а не через очередь уведомлений: очередь доставляет по
 * подпискам пользователя, а у гостя учётной записи нет — адрес известен только
 * из платежа (он же адрес чека 54-ФЗ). Идемпотентность обеспечивает вебхук:
 * повторная доставка того же payment.succeeded до `afterBookingPaymentSucceeded`
 * не доходит.
 *
 * Ошибка отправки не роняет обработку платежа — деньги уже приняты, бронь уже
 * подтверждена; несостоявшееся письмо это инцидент, а не повод откатывать
 * оплату.
 */
async function sendBookingReceipt(
  payment: Payment,
  booking: { id: string; metadata: unknown; offerVersionId: string | null },
  resourceName: string,
  times: { date: string; startTime: string; endTime: string },
  moduleSlug: "gazebos" | "ps-park"
): Promise<void> {
  const to = payment.customerEmail;
  if (!to) return;

  const metadata = (booking.metadata as Record<string, unknown> | null) ?? {};
  const offerVersion = booking.offerVersionId
    ? await prisma.offerVersion.findUnique({
        where: { id: booking.offerVersionId },
        select: { number: true, slug: true },
      })
    : null;
  if (!offerVersion) {
    // Без редакции письмо теряет смысл: его главный груз — ссылка на условия,
    // на которых заключён договор.
    await log.warn(EVENT_SOURCES.PAYMENTS, "Бронь оплачена без привязки к редакции оферты", {
      bookingId: booking.id,
      paymentId: payment.id,
    });
    return;
  }

  const playPark = moduleSlug === "ps-park";
  const manageToken = playPark ? null : manageTokenFor(booking.id);
  const items = (metadata.items ?? []) as { name?: string; skuName?: string; quantity?: number; price?: string | number; priceAtBooking?: string | number }[];
  const basePrice = Number(metadata.basePrice ?? payment.amount);
  const total = Number(metadata.totalPrice ?? payment.amount);
  const summary = playPark ? {
    title: "Перенос и вопросы по оплате",
    lines: [
      "Администратор поможет перенести неиспользованное время на том же столе с сохранением длительности и тарифа.",
      "Вопросы об оплате, ошибочных списаниях и неоказанных услугах рассматривает администратор.",
    ],
  } : buildCancellationSummary();

  const data: BookingReceiptData = {
    moduleSlug,
    bookingNumber: bookingNumber(booking.id),
    resourceName,
    date: times.date,
    startTime: times.startTime,
    endTime: times.endTime,
    lines: [
      { label: `Аренда ${playPark ? "игрового стола" : "беседки"} «${resourceName}»`, amount: basePrice },
      ...items.map((item) => ({
        label: `${item.skuName ?? item.name ?? "Позиция"} × ${Number(item.quantity ?? 0)}`,
        amount: Number(item.priceAtBooking ?? item.price ?? 0) * Number(item.quantity ?? 0),
      })),
    ],
    total,
    offerNumber: offerVersion.number,
    offerSlug: offerVersion.slug,
    cancellationTitle: summary.title,
    cancellationLines: summary.lines,
    manageUrl: manageToken
      ? `${process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000"}/booking/${manageToken}`
      : null,
  };

  const result = await sendTransactionalEmail({
    to,
    subject: `Бронирование ${data.bookingNumber} оплачено — ${playPark ? "Плей Парк" : "Барбекю Парк"}`,
    html: bookingReceiptHtml(data),
    text: bookingReceiptText(data),
  });

  if (!result.success) {
    await log.error(EVENT_SOURCES.PAYMENTS, "Не отправлено подтверждение бронирования", {
      bookingId: booking.id,
      paymentId: payment.id,
      error: result.error,
    });
  }
}

/** Причина автоотмены брони, по которой так и не пришли деньги. */
const UNPAID_CANCEL_REASON = "Оплата не завершена";

/** `keptAlive` — бронь ждёт другого незавершённого платежа, её не отменяли. */
export async function onBookingPaymentCanceled(
  tx: Tx,
  payment: Payment
): Promise<{ keptAlive: boolean }> {
  // Без блокировки два платежа, отменённые одновременно, видели бы друг друга
  // незавершёнными — и бронь осталась бы висеть в PENDING.
  await lockBooking(tx, payment.subjectId);
  const booking = await tx.booking.findUnique({ where: { id: payment.subjectId } });
  if (!booking) return { keptAlive: false };

  // Отменяем только неоплаченную PENDING-бронь (слот освобождается).
  // Подтверждённые брони и счета ps-park отмена платежа не трогает.
  if ((booking.moduleSlug === "gazebos" || (isPSParkReservation(payment) && isPSParkReservation(booking))) && booking.status === "PENDING") {
    // Клиент мог запросить вторую ссылку и платить по ней прямо сейчас.
    const otherLivePayment = await tx.payment.findFirst({
      where: {
        id: { not: payment.id },
        subjectType: "BOOKING",
        subjectId: booking.id,
        status: { in: ["PENDING", "WAITING_FOR_CAPTURE"] },
      },
      select: { id: true },
    });
    if (otherLivePayment) return { keptAlive: true };

    await tx.booking.updateMany({
      where: { id: booking.id, status: "PENDING" },
      data: { status: "CANCELLED", cancelReason: UNPAID_CANCEL_REASON },
    });
  }
  return { keptAlive: false };
}

/** Возвращённые деньги больше не покрывают бронь: иначе её закроют без оплаты. */
export async function onBookingPaymentRefunded(tx: Tx, bookingId: string, amount: number): Promise<void> {
  await lockBooking(tx, bookingId);
  const booking = await tx.booking.findUnique({ where: { id: bookingId } });
  if (!booking) return;

  const metadata = (booking.metadata as BookingMetadata | null) ?? {};
  const onlinePaidAmount = Math.max(0, Number(metadata.onlinePaidAmount ?? 0) - amount);
  await tx.booking.update({
    where: { id: bookingId },
    data: { metadata: { ...metadata, onlinePaidAmount: onlinePaidAmount.toFixed(2) } as Prisma.InputJsonValue },
  });
}

export async function afterBookingPaymentCanceled(payment: Payment): Promise<void> {
  const booking = await prisma.booking.findUnique({ where: { id: payment.subjectId } });
  // Сообщаем, только если бронь отменила именно неоплата. Бронь, которую клиент
  // или менеджер отменили раньше, уже получила своё «отменена» — второе, да ещё
  // с причиной «оплата не поступила», было бы неправдой.
  if (!booking || booking.status !== "CANCELLED" || booking.cancelReason !== UNPAID_CANCEL_REASON) {
    return;
  }
  const resource = await prisma.resource.findUnique({
    where: { id: booking.resourceId },
    select: { name: true },
  });
  enqueueNotification({
    type: "booking.cancelled",
    moduleSlug: booking.moduleSlug,
    entityId: booking.id,
    userId: booking.userId ?? undefined,
    actor: "admin",
    // Бронь, оплачиваемую сразу при создании, персонал не видел — значит, и
    // её отмена за неоплатой ему не новость. Брони из бота/Mini App смена
    // видела и об отмене узнаёт как раньше.
    ...(isHiddenFromStaff(booking.metadata) && { staffAudience: "none" as const }),
    data: {
      resourceName: resource?.name || "",
      ...bookingTimeStrings(booking),
      cancelledBecause: "unpaid",
    },
  });
}
