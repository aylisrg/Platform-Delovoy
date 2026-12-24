import { prisma } from "@/lib/db";
import { randomUUID } from "node:crypto";
import type { Payment, PaymentRefund, Prisma } from "@prisma/client";
import { log, logAudit } from "@/lib/logger";
import { EVENT_SOURCES } from "@/lib/event-sources";
import {
  createPayment as yooCreatePayment,
  getPayment as yooGetPayment,
  createRefund as yooCreateRefund,
  getRefund as yooGetRefund,
  listPaymentRefunds as yooListPaymentRefunds,
  isYooKassaConfigured,
  newIdempotenceKey,
  toAmountValue,
  YooKassaError,
} from "@/lib/yookassa/client";
import {
  buildReceipt,
  receiptsEnabled,
  resolveVatCode,
  ReceiptContactError,
  ReceiptVatCodeError,
  LEGACY_VAT_CODE,
  type ReceiptItemInput,
} from "@/lib/yookassa/receipts";
import type {
  CreatePaymentRequest,
  CreateRefundRequest,
  YooPayment,
  YooRefund,
} from "@/lib/yookassa/types";
import { isPSParkReservation } from "@/modules/booking/payment-flow";
import { enqueueNotification } from "@/modules/notifications/queue";
import { recordPaidStep } from "@/modules/analytics/product-events";
import {
  PaymentError,
  type AutoRefundResult,
  type AutoRefundTrigger,
  type BookingPaymentDetail,
  type BookingPaymentStatus,
  type BookingPaymentSummary,
  type CreateOnlinePaymentInput,
  type PublicPaymentStatus,
  type ReconcileReport,
  type RefundInput,
} from "./types";

/**
 * Модуль payments — бизнес-логика онлайн-оплаты (провайдер: ЮKassa).
 * План: docs/architecture/2026-07-08-yookassa-integration-plan.md,
 * PRD: docs/requirements/2026-07-09-payments-module-prd.md.
 *
 * Принципы:
 * - Источник истины по статусу — API провайдера: вебхук и reconciliation
 *   делают re-fetch платежа и только потом применяют переход.
 * - Переходы статусов — compare-and-swap (updateMany с where по статусу):
 *   повторный вебхук/гонка = no-op.
 * - Доменные эффекты (подтверждение брони, активация абонемента, леджер)
 *   выполняются в ОДНОЙ транзакции с переходом статуса.
 */

const MODULE_SLUG = EVENT_SOURCES.PAYMENTS;

/** Окно оплаты pending-платежа ЮKassa ~1 час; наш TTL совпадает. */
const PENDING_TTL_MINUTES = 60;

/** Политика возвратов (решение владельца): полный возврат при отмене гостем
 *  более чем за N часов до начала; позже — без возврата. */
export const CLIENT_REFUND_THRESHOLD_HOURS = 24;

const NON_FINAL_STATUSES = ["PENDING", "WAITING_FOR_CAPTURE"] as const;

function decimalToNumber(value: Prisma.Decimal | number): number {
  return Number(value.toString());
}

function formatAmount(value: Prisma.Decimal | number): string {
  return decimalToNumber(value).toLocaleString("ru-RU", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

// === Создание платежа ===

export async function createOnlinePayment(input: CreateOnlinePaymentInput): Promise<Payment> {
  if (!isYooKassaConfigured()) {
    throw new PaymentError(
      "PAYMENTS_NOT_CONFIGURED",
      "Онлайн-оплата временно недоступна"
    );
  }
  if (!Number.isFinite(input.amount) || input.amount <= 0) {
    throw new PaymentError("INVALID_AMOUNT", "Сумма платежа должна быть больше нуля");
  }

  if (input.idempotenceKey) {
    const existing = await prisma.payment.findUnique({ where: { idempotenceKey: input.idempotenceKey } });
    if (existing) {
      assertSameOperation(existing, input);
      return resumePaymentCreation(existing);
    }
  }

  let receipt;
  // Ставку фиксируем на момент продажи: чек возврата обязан её повторить,
  // а YOOKASSA_VAT_CODE к тому времени может уже смениться.
  let saleVatCode: number | null = null;
  try {
    receipt = buildReceipt(
      { email: input.customerEmail, phone: input.customerPhone },
      input.receiptItems
    );
    saleVatCode = receiptsEnabled() ? resolveVatCode() : null;
  } catch (err) {
    if (err instanceof ReceiptContactError) {
      throw new PaymentError(err.code, err.message);
    }
    if (err instanceof ReceiptVatCodeError) {
      log.critical(MODULE_SLUG, "Некорректный YOOKASSA_VAT_CODE — платежи остановлены", {
        error: err.message,
      });
      throw new PaymentError(err.code, "Онлайн-оплата временно недоступна");
    }
    throw err;
  }

  // Idempotence-Key сохраняется ДО запроса: ретрай после 5xx/сети пойдёт
  // с тем же ключом и не создаст второй платёж у провайдера.
  const idempotenceKey = input.idempotenceKey ?? newIdempotenceKey();
  const reservedId = input.idempotenceKey ? randomUUID() : undefined;
  const creationRequest: CreatePaymentRequest | undefined = reservedId ? {
    amount: { value: toAmountValue(input.amount), currency: "RUB" },
    capture: true,
    confirmation: { type: "redirect", return_url: input.returnUrl.replace("{paymentId}", reservedId) },
    description: input.description.slice(0, 128),
    metadata: { paymentId: reservedId, subjectType: input.subjectType, subjectId: input.subjectId },
    ...(receipt && { receipt }),
    ...(input.userId && { merchant_customer_id: input.userId }),
  } : undefined;
  let payment: Payment;
  try {
    payment = await prisma.payment.create({
    data: {
      ...(reservedId && { id: reservedId }),
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      moduleSlug: input.moduleSlug,
      amount: input.amount,
      description: input.description.slice(0, 128),
      userId: input.userId ?? null,
      createdById: input.createdById ?? null,
      customerEmail: input.customerEmail ?? null,
      customerPhone: input.customerPhone ?? null,
      idempotenceKey,
      expiresAt: new Date(Date.now() + PENDING_TTL_MINUTES * 60_000),
      metadata: {
        ...(input.metadata ?? {}),
        ...(creationRequest && { creationRequest }),
        ...(saleVatCode !== null && { vatCode: saleVatCode }),
        receiptItems: input.receiptItems.map((item) => ({
          description: item.description,
          amount: toAmountValue(item.amount),
          quantity: item.quantity ?? 1,
          paymentMode: item.paymentMode ?? "full_payment",
          paymentSubject: item.paymentSubject ?? "service",
        })),
      } as Prisma.InputJsonValue,
    },
    });
  } catch (error) {
    // Конкурентный повтор запроса: уникальный ключ в БД выбирает один Payment.
    if (input.idempotenceKey && (error as { code?: string }).code === "P2002") {
      const existing = await prisma.payment.findUnique({ where: { idempotenceKey } });
      if (existing) {
        assertSameOperation(existing, input);
        return resumePaymentCreation(existing);
      }
    }
    throw error;
  }

  if (creationRequest) {
    await logAudit(input.userId ?? "system", "payment.create", "Payment", payment.id, {
      subjectType: input.subjectType, subjectId: input.subjectId, moduleSlug: input.moduleSlug,
      amount: toAmountValue(input.amount),
    });
    return resumePaymentCreation(payment);
  }

  // Плейсхолдер {paymentId} в returnUrl подставляется после создания строки —
  // страница ожидания оплаты адресуется нашим id платежа.
  const returnUrl = input.returnUrl.replace("{paymentId}", payment.id);

  let remote: YooPayment;
  try {
    remote = await yooCreatePayment(
      {
        amount: { value: toAmountValue(input.amount), currency: "RUB" },
        capture: true,
        confirmation: { type: "redirect", return_url: returnUrl },
        description: input.description.slice(0, 128),
        metadata: {
          paymentId: payment.id,
          subjectType: input.subjectType,
          subjectId: input.subjectId,
        },
        ...(receipt && { receipt }),
        ...(input.userId && { merchant_customer_id: input.userId }),
      },
      idempotenceKey
    );
  } catch (err) {
    const reason = err instanceof YooKassaError ? `create_failed: ${err.code}` : "create_failed";
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: "CANCELED", cancellationReason: reason },
    });
    await log.error(MODULE_SLUG, "Не удалось создать платёж в ЮKassa", {
      paymentId: payment.id,
      error: err instanceof Error ? err.message : String(err),
    });
    throw new PaymentError(
      "PAYMENT_CREATE_FAILED",
      "Не удалось создать платёж. Попробуйте позже."
    );
  }

  const updated = await prisma.payment.update({
    where: { id: payment.id },
    data: {
      providerPaymentId: remote.id,
      confirmationUrl: remote.confirmation?.confirmation_url ?? null,
      isTest: remote.test ?? false,
    },
  });

  await logAudit(
    input.createdById ?? input.userId ?? "system",
    "payment.create",
    "Payment",
    payment.id,
    {
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      moduleSlug: input.moduleSlug,
      amount: toAmountValue(input.amount),
      providerPaymentId: remote.id,
    }
  );

  return updated;
}

function assertSameOperation(payment: Payment, input: CreateOnlinePaymentInput): void {
  if (payment.subjectType !== input.subjectType || payment.subjectId !== input.subjectId ||
      payment.moduleSlug !== input.moduleSlug || Number(payment.amount) !== input.amount) {
    throw new PaymentError("PAYMENT_OPERATION_CONFLICT", "Параметры оплаты изменились");
  }
}

/** Повторяется сохранённый запрос, а не вновь рассчитанный чек/тариф. */
async function resumePaymentCreation(payment: Payment): Promise<Payment> {
  if (payment.status === "CANCELED") {
    throw new PaymentError("PAYMENT_CANCELED", "Оплата отменена. Выберите время заново.");
  }
  if (!NON_FINAL_STATUSES.includes(payment.status as typeof NON_FINAL_STATUSES[number])) {
    return payment;
  }
  let remote: YooPayment;
  if (payment.providerPaymentId) {
    if (payment.confirmationUrl) return payment;
    // Ранний webhook мог сохранить provider id до обрыва ответа create.
    // Ссылку восстанавливаем чтением существующего платежа, без нового POST.
    try {
      remote = await yooGetPayment(payment.providerPaymentId);
    } catch {
      throw new PaymentError("PAYMENT_CREATE_PENDING", "Не удалось получить ссылку. Повторите оплату — повторного списания не будет.");
    }
  } else {
    const metadata = payment.metadata as Record<string, unknown> | null;
    const request = metadata?.creationRequest as CreatePaymentRequest | undefined;
    // ЮKassa гарантирует идемпотентность 24 часа. После окна нельзя отправлять
    // POST повторно: неизвестный исход требует сверки, а не второго списания.
    if (!request || Date.now() - payment.createdAt.getTime() >= 24 * 3_600_000) {
      throw new PaymentError("PAYMENT_REVIEW_REQUIRED", "Статус оплаты уточняется. Обратитесь в парк.");
    }
    try {
      remote = await yooCreatePayment(request, payment.idempotenceKey);
    } catch (error) {
      const definiteFailure = error instanceof YooKassaError && error.httpStatus >= 400 &&
        error.httpStatus < 500 && error.httpStatus !== 429;
      if (definiteFailure) {
        await markCanceled(payment.id, `create_failed: ${error.code}`);
        throw new PaymentError("PAYMENT_CANCELED", "Не удалось оформить оплату. Выберите время заново.");
      }
      // Таймаут/5xx не доказывает отказ: сохраняем PENDING и тот же ключ.
      await log.warn(MODULE_SLUG, "Исход создания платежа неизвестен; будет повторён тот же запрос", { paymentId: payment.id });
      throw new PaymentError("PAYMENT_CREATE_PENDING", "Не удалось получить ссылку. Повторите оплату — повторного списания не будет.");
    }
  }
  assertReservationProviderState(payment, remote);
  const updated = await prisma.payment.update({
    where: { id: payment.id },
    data: { providerPaymentId: remote.id, confirmationUrl: remote.confirmation?.confirmation_url ?? null, isTest: remote.test ?? false },
  });
  await applyProviderState(payment.id, remote, payment);
  const current = await prisma.payment.findUniqueOrThrow({ where: { id: updated.id } });
  if (current.status === "CANCELED") throw new PaymentError("PAYMENT_CANCELED", "Оплата отменена. Выберите время заново.");
  return current;
}

function assertReservationProviderState(payment: Payment, remote: YooPayment): void {
  if (!isPSParkReservation(payment)) return;
  if (remote.amount.currency !== payment.currency || Number(remote.amount.value) !== Number(payment.amount) ||
      remote.metadata?.paymentId !== payment.id || remote.metadata?.subjectId !== payment.subjectId ||
      remote.metadata?.subjectType !== payment.subjectType ||
      (payment.providerPaymentId && remote.id !== payment.providerPaymentId) ||
      (remote.status === "succeeded" && remote.paid !== true)) {
    throw new PaymentError("PAYMENT_VERIFICATION_FAILED", "Платёж требует проверки");
  }
}

// === Синхронизация состояния с провайдером ===

/** Вебхук: по providerPaymentId делаем re-fetch и применяем актуальный статус. */
export async function syncPaymentByProviderId(providerPaymentId: string, paymentIdHint?: string): Promise<void> {
  let payment = await prisma.payment.findUnique({ where: { providerPaymentId } });
  let remote: YooPayment | undefined;
  if (!payment && paymentIdHint) {
    const candidate = await prisma.payment.findUnique({ where: { id: paymentIdHint } });
    if (candidate && isPSParkReservation(candidate)) {
      remote = await yooGetPayment(providerPaymentId);
      assertReservationProviderState(candidate, remote);
      if (remote.id !== providerPaymentId) throw new PaymentError("PAYMENT_VERIFICATION_FAILED", "Платёж требует проверки");
      // ID из тела — лишь подсказка. Привязываем только после re-fetch и
      // проверки metadata/суммы/валюты, не меняя уже установленную связь.
      await prisma.payment.updateMany({
        where: { id: candidate.id, providerPaymentId: null },
        data: { providerPaymentId },
      });
      payment = await prisma.payment.findUnique({ where: { id: candidate.id } });
      if (!payment || payment.providerPaymentId !== providerPaymentId) {
        throw new PaymentError("PAYMENT_VERIFICATION_FAILED", "Платёж требует проверки");
      }
    }
  }
  if (!payment) {
    await log.warn(MODULE_SLUG, "Вебхук по неизвестному платежу", { providerPaymentId });
    return;
  }
  remote ??= await yooGetPayment(providerPaymentId);
  assertReservationProviderState(payment, remote);
  await applyProviderState(payment.id, remote, payment);
}

async function applyProviderState(paymentId: string, remote: YooPayment, payment?: Payment): Promise<void> {
  switch (remote.status) {
    case "succeeded":
      await markSucceeded(paymentId, remote, payment ? isPSParkReservation(payment) : false);
      return;
    case "canceled":
      await markCanceled(paymentId, remote.cancellation_details?.reason ?? "canceled");
      return;
    case "waiting_for_capture":
      await prisma.payment.updateMany({
        where: { id: paymentId, status: "PENDING" },
        data: { status: "WAITING_FOR_CAPTURE" },
      });
      return;
    case "pending":
      return; // ждём дальше
  }
}

async function applySubjectEffectsOnSuccess(
  tx: Prisma.TransactionClient,
  payment: Payment
): Promise<{ bookingGone: boolean } | void> {
  switch (payment.subjectType) {
    case "BOOKING": {
      const { onBookingPaymentSucceeded } = await import("./subjects/booking");
      return onBookingPaymentSucceeded(tx, payment);
    }
    case "SUBSCRIPTION": {
      const { onSubscriptionPaymentSucceeded } = await import("./subjects/subscription");
      await onSubscriptionPaymentSucceeded(tx, payment);
      return;
    }
    case "ORDER": {
      const { onOrderPaymentSucceeded } = await import("./subjects/order");
      await onOrderPaymentSucceeded(tx, payment);
      return;
    }
    default:
      // eslint-disable-next-line no-restricted-syntax -- атомарная запись внутри $transaction, logger.ts вне её недопустим
      await tx.systemEvent.create({
        data: {
          level: "ERROR",
          source: MODULE_SLUG,
          message: `Оплата получена для нереализованного subjectType: ${payment.subjectType}`,
          metadata: { paymentId: payment.id },
        },
      });
  }
}

async function applySubjectEffectsOnCancel(
  tx: Prisma.TransactionClient,
  payment: Payment
): Promise<{ keptAlive: boolean } | void> {
  switch (payment.subjectType) {
    case "BOOKING": {
      const { onBookingPaymentCanceled } = await import("./subjects/booking");
      return onBookingPaymentCanceled(tx, payment);
    }
    case "SUBSCRIPTION": {
      const { onSubscriptionPaymentCanceled } = await import("./subjects/subscription");
      await onSubscriptionPaymentCanceled(tx, payment);
      return;
    }
    case "ORDER": {
      const { onOrderPaymentCanceled } = await import("./subjects/order");
      await onOrderPaymentCanceled(tx, payment);
      return;
    }
    default:
      return;
  }
}

async function markSucceeded(paymentId: string, remote: YooPayment, reservation = false): Promise<void> {
  const result = await prisma.$transaction(async (tx) => {
    // CAS: только из нефинального статуса. Повторный вебхук = count 0 = no-op.
    const res = await tx.payment.updateMany({
      where: { id: paymentId, status: { in: [...NON_FINAL_STATUSES, ...(reservation ? ["CANCELED" as const] : [])] } },
      data: {
        status: "SUCCEEDED",
        paidAt: remote.captured_at ? new Date(remote.captured_at) : new Date(),
        paymentMethodType: remote.payment_method?.type ?? null,
        isTest: remote.test ?? false,
      },
    });
    if (res.count === 0) return null;

    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const effects = await applySubjectEffectsOnSuccess(tx, payment);

    await tx.auditLog.create({
      data: {
        userId: payment.userId ?? "system",
        action: "payment.succeeded",
        entity: "Payment",
        entityId: payment.id,
        metadata: {
          subjectType: payment.subjectType,
          subjectId: payment.subjectId,
          amount: payment.amount.toString(),
          paymentMethodType: remote.payment_method?.type ?? null,
        },
      },
    });

    return { payment, bookingGone: effects?.bookingGone ?? false };
  });

  if (!result) return;
  const applied = result.payment;

  enqueueNotification({
    type: "payment.succeeded",
    moduleSlug: applied.moduleSlug,
    entityId: applied.id,
    userId: applied.userId ?? undefined,
    data: {
      amount: formatAmount(applied.amount),
      description: applied.description,
      // По предмету платежа админ-текст подтягивает бронь (ресурс, слот,
      // клиента): «оплачена беседка» должно читаться без панели.
      subjectType: applied.subjectType,
      subjectId: applied.subjectId,
      ...(isPSParkReservation(applied) && { paymentPurpose: "reservation" }),
      // Иначе по удалённой брони смена прочла бы «подтверждена, делать нечего».
      ...(result.bookingGone && { bookingStatus: "CANCELLED" }),
    },
  });

  // First-party воронка, шаг `paid` (US-1 эпика #583, ADR 2026-09-16 §5.4).
  // После транзакции — не удлиняет и не может откатить оплату; тихо
  // no-op для moduleSlug вне каталога воронок (rental, subscriptions).
  void recordPaidStep(applied.moduleSlug, applied.subjectId, {
    amountRub: Number(applied.amount),
  });

  if (applied.subjectType === "BOOKING") {
    const { afterBookingPaymentSucceeded } = await import("./subjects/booking");
    await afterBookingPaymentSucceeded(applied);
  }
  if (applied.subjectType === "ORDER") {
    const { afterOrderPaymentSucceeded } = await import("./subjects/order");
    await afterOrderPaymentSucceeded(applied);
  }
  if (applied.subjectType === "SUBSCRIPTION") {
    const { afterSubscriptionPaymentSucceeded } = await import("./subjects/subscription");
    await afterSubscriptionPaymentSucceeded(applied);
  }
}

async function markCanceled(paymentId: string, reason: string): Promise<void> {
  const result = await prisma.$transaction(async (tx) => {
    const res = await tx.payment.updateMany({
      where: { id: paymentId, status: { in: [...NON_FINAL_STATUSES] } },
      data: { status: "CANCELED", cancellationReason: reason },
    });
    if (res.count === 0) return null;

    const payment = await tx.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const effects = await applySubjectEffectsOnCancel(tx, payment);
    return { payment, keptAlive: effects?.keptAlive ?? false };
  });

  // Бронь ждёт другого платежа — «оформите бронь заново» было бы неправдой.
  if (!result || result.keptAlive) return;
  const applied = result.payment;

  enqueueNotification({
    type: "payment.canceled",
    moduleSlug: applied.moduleSlug,
    entityId: applied.id,
    userId: applied.userId ?? undefined,
    data: {
      amount: formatAmount(applied.amount),
      description: applied.description,
      reason,
      // Что будет с предметом оплаты, зависит от его типа: бронь беседки,
      // заказ и абонемент отменяются вместе с платежом, счёт PS Park — нет.
      subjectType: applied.subjectType,
      ...(isPSParkReservation(applied) && { paymentPurpose: "reservation" }),
    },
  });

  if (applied.subjectType === "BOOKING") {
    const { afterBookingPaymentCanceled } = await import("./subjects/booking");
    await afterBookingPaymentCanceled(applied);
  }
}

// === Возвраты ===

/** ЮKassa гарантирует идемпотентность ключа 24 часа — дальше POST повторять нельзя. */
const REFUND_RETRY_WINDOW_MS = 24 * 3_600_000;

/**
 * Полный возврат остатка платежа (решение владельца: возвраты всегда полные).
 * Возвращает id локального возврата.
 *
 * Обрыв связи или 5xx НЕ доказывают отказ: деньги могли уйти. Такой возврат
 * остаётся `pending` с тем же ключом идемпотентности, исход досверяют вебхук
 * и reconciliation-cron. `canceled` ставим только при определённом отказе.
 * Повторный вызов при живом `pending` возвращает его же, а не создаёт второй.
 */
export async function refundPayment(paymentId: string, input: RefundInput): Promise<string> {
  const { payment, refund, request } = await reserveRefund(paymentId, input);
  if (!request) return refund.id;

  const audit = (providerRefundId: string | null) =>
    logAudit(input.performedById, "payment.refund", "Payment", payment.id, {
      refundId: refund.id,
      providerRefundId,
      amount: request.amount.value,
      reason: input.reason,
      performedByName: input.performedByName,
    });

  let remote: YooRefund;
  try {
    remote = await yooCreateRefund(request, refund.idempotenceKey);
  } catch (err) {
    if (!isDefiniteRefundFailure(err)) {
      await log.warn(MODULE_SLUG, "Исход возврата неизвестен; будет сверен с ЮKassa", {
        paymentId: payment.id,
        refundId: refund.id,
        error: err instanceof Error ? err.message : String(err),
      });
      await audit(null);
      return refund.id;
    }
    await cancelRefund(refund.id);
    throw await refundRejected(payment.id, err.code, err.message);
  }

  await prisma.paymentRefund.update({
    where: { id: refund.id },
    data: { providerRefundId: remote.id },
  });

  if (remote.status === "canceled") {
    await cancelRefund(refund.id);
    const reason = remote.cancellation_details?.reason ?? "canceled";
    throw await refundRejected(payment.id, reason, `Возврат отклонён: ${reason}`);
  }

  await audit(remote.id);

  if (remote.status === "succeeded") {
    await finalizeRefund(refund.id);
  }

  return refund.id;
}

/**
 * Проверка и резерв возврата под блокировкой платежа: два одновременных
 * запроса не создадут два возврата. `request: null` — возврат уже в обработке.
 */
async function reserveRefund(
  paymentId: string,
  input: RefundInput
): Promise<{ payment: Payment; refund: PaymentRefund; request: CreateRefundRequest | null }> {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "Payment" WHERE id = ${paymentId} FOR UPDATE`;
    const payment = await tx.payment.findUnique({ where: { id: paymentId } });
    if (!payment) {
      throw new PaymentError("PAYMENT_NOT_FOUND", "Платёж не найден");
    }
    if (payment.status !== "SUCCEEDED" && payment.status !== "PARTIALLY_REFUNDED") {
      throw new PaymentError(
        "REFUND_NOT_ALLOWED",
        "Возврат возможен только для успешно оплаченного платежа"
      );
    }
    if (!payment.providerPaymentId) {
      throw new PaymentError("REFUND_NOT_ALLOWED", "У платежа нет идентификатора провайдера");
    }

    const inProgress = await tx.paymentRefund.findFirst({
      where: { paymentId: payment.id, status: "pending" },
      orderBy: { createdAt: "desc" },
    });
    if (inProgress) return { payment, refund: inProgress, request: null };

    const remaining = decimalToNumber(payment.amount) - decimalToNumber(payment.refundedAmount);
    if (remaining <= 0) {
      throw new PaymentError("ALREADY_REFUNDED", "Платёж уже полностью возвращён");
    }

    const request = buildRefundRequest(payment, { amount: remaining, reason: input.reason });
    const refund = await tx.paymentRefund.create({
      data: {
        paymentId: payment.id,
        idempotenceKey: newIdempotenceKey(),
        amount: remaining,
        reason: input.reason,
        createdById: input.performedById,
      },
    });
    return { payment, refund, request };
  });
}

/**
 * Тело возврата целиком выводится из платежа и строки возврата: повтор с тем
 * же ключом идемпотентности обязан нести те же данные.
 */
function buildRefundRequest(
  payment: Payment,
  refund: { amount: Prisma.Decimal | number; reason: string }
): CreateRefundRequest {
  // Чек возврата — из снапшота позиций, сохранённого при создании платежа.
  const meta = (payment.metadata as Record<string, unknown> | null) ?? {};
  const snapshotItems = (meta.receiptItems ?? []) as Array<{
    description: string;
    amount: string;
    quantity: number;
    paymentMode?: ReceiptItemInput["paymentMode"];
    paymentSubject?: ReceiptItemInput["paymentSubject"];
  }>;
  // Ставка НДС — из снапшота продажи. У платежей, созданных до перехода на
  // 5 %, её в metadata нет: они пробивались «без НДС» (LEGACY_VAT_CODE).
  const saleVatCode = typeof meta.vatCode === "number" ? meta.vatCode : LEGACY_VAT_CODE;
  const amount = decimalToNumber(refund.amount);
  const receiptItems: ReceiptItemInput[] =
    snapshotItems.length > 0
      ? snapshotItems.map((item) => ({
          description: item.description,
          amount: item.amount,
          quantity: item.quantity,
          paymentMode: item.paymentMode,
          paymentSubject: item.paymentSubject,
          vatCode: saleVatCode,
        }))
      : [{ description: payment.description, amount, vatCode: saleVatCode }];
  const receipt = buildReceipt(
    { email: payment.customerEmail, phone: payment.customerPhone },
    receiptItems
  );
  return {
    payment_id: payment.providerPaymentId!,
    amount: { value: toAmountValue(amount), currency: "RUB" },
    description: refund.reason.slice(0, 250),
    ...(receipt && { receipt }),
  };
}

/**
 * Возврат точно не состоялся: провайдер ответил 4xx либо запрос не уходил
 * вовсе (клиент не настроен). 429, 5xx, сеть и нечитаемый ответ — неизвестность.
 */
function isDefiniteRefundFailure(err: unknown): err is YooKassaError {
  if (!(err instanceof YooKassaError)) return false;
  if (err.code === "not_configured") return true;
  return err.httpStatus >= 400 && err.httpStatus < 500 && err.httpStatus !== 429;
}

/** CAS: возврат, который вебхук успел подтвердить, отменить нельзя. */
async function cancelRefund(refundId: string): Promise<boolean> {
  const res = await prisma.paymentRefund.updateMany({
    where: { id: refundId, status: "pending" },
    data: { status: "canceled" },
  });
  return res.count > 0;
}

async function refundRejected(
  paymentId: string,
  code: string,
  message: string
): Promise<PaymentError> {
  if (code === "insufficient_funds") {
    await log.warn(MODULE_SLUG, "Возврат отклонён: недостаточно средств на балансе магазина", {
      paymentId,
    });
    return new PaymentError(
      "REFUND_INSUFFICIENT_FUNDS",
      "На балансе магазина ЮKassa недостаточно средств для возврата. Попробуйте позже."
    );
  }
  await log.error(MODULE_SLUG, "Возврат не создан", { paymentId, error: message });
  return new PaymentError("REFUND_FAILED", "Не удалось оформить возврат. Попробуйте позже.");
}

/**
 * Финализация возврата: инкремент refundedAmount, статус платежа, леджер,
 * уведомление. Идемпотентна (CAS pending → succeeded) — вызывается и сразу
 * после createRefund, и из вебхука refund.succeeded.
 */
export async function finalizeRefund(refundId: string): Promise<void> {
  const applied = await prisma.$transaction(async (tx) => {
    const res = await tx.paymentRefund.updateMany({
      where: { id: refundId, status: "pending" },
      data: { status: "succeeded" },
    });
    if (res.count === 0) return null;

    const refund = await tx.paymentRefund.findUniqueOrThrow({ where: { id: refundId } });
    const payment = await tx.payment.findUniqueOrThrow({ where: { id: refund.paymentId } });

    const newRefunded = decimalToNumber(payment.refundedAmount) + decimalToNumber(refund.amount);
    const fullyRefunded = newRefunded >= decimalToNumber(payment.amount) - 0.005;
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        refundedAmount: newRefunded,
        status: fullyRefunded ? "REFUNDED" : "PARTIALLY_REFUNDED",
      },
    });
    if (payment.subjectType === "BOOKING") {
      const { onBookingPaymentRefunded } = await import("./subjects/booking");
      await onBookingPaymentRefunded(tx, payment.subjectId, decimalToNumber(refund.amount));
    }

    // Леджер: возвраты со знаком минус — SUM(totalAmount) остаётся честной выручкой.
    await tx.financialTransaction.create({
      data: {
        moduleSlug: payment.moduleSlug,
        type: "REFUND",
        bookingId: payment.subjectType === "BOOKING" ? payment.subjectId : null,
        totalAmount: -decimalToNumber(refund.amount),
        cashAmount: 0,
        cardAmount: 0,
        performedById: refund.createdById,
        performedByName: "Возврат (ЮKassa)",
        description: `Возврат: ${payment.description}`,
        metadata: {
          paymentId: payment.id,
          refundId: refund.id,
          providerRefundId: refund.providerRefundId,
          reason: refund.reason,
        },
      },
    });

    return { refund, payment };
  });

  if (!applied) return;

  enqueueNotification({
    type: "payment.refund.succeeded",
    moduleSlug: applied.payment.moduleSlug,
    entityId: applied.payment.id,
    userId: applied.payment.userId ?? undefined,
    data: {
      amount: formatAmount(applied.refund.amount),
      description: applied.payment.description,
    },
  });
}

/**
 * Вебхук refund.succeeded: re-fetch возврата и применение актуального статуса.
 * Возврат, ответ на создание которого потерян, providerRefundId ещё не знает —
 * такой находим по платежу и сумме.
 */
export async function syncRefundByProviderId(providerRefundId: string): Promise<void> {
  let remote: YooRefund;
  try {
    remote = await yooGetRefund(providerRefundId);
  } catch (err) {
    if (err instanceof YooKassaError && err.httpStatus === 404) {
      await log.warn(MODULE_SLUG, "Вебхук по неизвестному возврату", { providerRefundId });
      return;
    }
    throw err;
  }

  const refund =
    (await prisma.paymentRefund.findUnique({ where: { providerRefundId } })) ??
    (await findUnboundRefund(remote));
  if (!refund) {
    // Деньги ушли, а в леджере возврата нет (например, оформлен в ЛК ЮKassa).
    await log.error(MODULE_SLUG, "Возврат проведён в ЮKassa, но не найден в системе — нужна сверка", {
      providerRefundId,
      providerPaymentId: remote.payment_id,
    });
    return;
  }
  await applyRefundState(refund, remote);
}

async function findUnboundRefund(remote: YooRefund): Promise<PaymentRefund | null> {
  const candidates = await prisma.paymentRefund.findMany({
    where: {
      status: "pending",
      providerRefundId: null,
      payment: { providerPaymentId: remote.payment_id },
    },
    orderBy: { createdAt: "asc" },
  });
  return (
    candidates.find((r) => decimalToNumber(r.amount) === Number(remote.amount.value)) ?? null
  );
}

/** Привязывает возврат к провайдеру и применяет его статус. Идемпотентна. */
async function applyRefundState(refund: PaymentRefund, remote: YooRefund): Promise<void> {
  if (!refund.providerRefundId) {
    await prisma.paymentRefund.updateMany({
      where: { id: refund.id, providerRefundId: null },
      data: { providerRefundId: remote.id },
    });
  }
  if (remote.status === "succeeded") {
    await finalizeRefund(refund.id);
  } else if (remote.status === "canceled") {
    await giveUpRefund(refund, remote.cancellation_details?.reason ?? "canceled");
  }
}

/** Персоналу обещали «возврат обрабатывается» — об отказе он должен узнать. */
async function giveUpRefund(refund: PaymentRefund, reason: string): Promise<void> {
  if (!(await cancelRefund(refund.id))) return;
  const why = reason === "insufficient_funds" ? "недостаточно средств на балансе ЮKassa" : reason;
  await log.critical(
    MODULE_SLUG,
    `Возврат не выполнен (${why}) — оформите его повторно. Платёж ${refund.paymentId}`,
    { paymentId: refund.paymentId, refundId: refund.id }
  );
}

/** Досверка одного зависшего возврата (reconciliation-cron). */
async function settlePendingRefund(refund: PaymentRefund & { payment: Payment }): Promise<void> {
  const { payment } = refund;
  let remote = refund.providerRefundId
    ? await yooGetRefund(refund.providerRefundId)
    : await findRemoteRefund(refund, payment);

  if (!remote) {
    // У провайдера возврата нет — значит, деньги не уходили.
    if (Date.now() - refund.createdAt.getTime() >= REFUND_RETRY_WINDOW_MS) {
      await giveUpRefund(refund, "не дошёл до ЮKassa за 24 часа");
      return;
    }
    try {
      remote = await yooCreateRefund(buildRefundRequest(payment, refund), refund.idempotenceKey);
    } catch (err) {
      if (!isDefiniteRefundFailure(err)) throw err;
      await giveUpRefund(refund, err.code);
      return;
    }
  }
  await applyRefundState(refund, remote);
}

/** Возврат провайдера, который создал наш потерянный запрос. */
async function findRemoteRefund(
  refund: PaymentRefund,
  payment: Payment
): Promise<YooRefund | null> {
  if (!payment.providerPaymentId) return null;
  const sameAmount = (await yooListPaymentRefunds(payment.providerPaymentId)).filter(
    (r) => Number(r.amount.value) === decimalToNumber(refund.amount)
  );
  if (sameAmount.length === 0) return null;

  // Прежние попытки по этому же платежу уже привязаны к своим строкам.
  const bound = await prisma.paymentRefund.findMany({
    where: { providerRefundId: { in: sameAmount.map((r) => r.id) } },
    select: { providerRefundId: true },
  });
  const taken = new Set(bound.map((r) => r.providerRefundId));
  const free = sameAmount.filter((r) => !taken.has(r.id));
  return free.find((r) => r.status !== "canceled") ?? free[0] ?? null;
}

/**
 * Автовозврат по политике отмены (решение владельца):
 * - отмена гостем > 24 ч до начала → полный возврат;
 * - отмена гостем ≤ 24 ч → без возврата;
 * - отмена парком/менеджером → полный возврат всегда.
 * Ошибка возврата НЕ блокирует отмену — логируется для ручного разбора.
 */
export async function autoRefundOnCancellation(params: {
  subjectType: Payment["subjectType"];
  subjectId: string;
  trigger: AutoRefundTrigger;
  eventStartTime?: Date;
}): Promise<AutoRefundResult> {
  if (params.trigger === "client_cancellation") {
    const startTime = params.eventStartTime;
    const hoursUntilStart = startTime
      ? (startTime.getTime() - Date.now()) / 3_600_000
      : 0;
    if (hoursUntilStart <= CLIENT_REFUND_THRESHOLD_HOURS) {
      return { refunded: false, reason: "within_24h" };
    }
  }

  const payment = await prisma.payment.findFirst({
    where: {
      subjectType: params.subjectType,
      subjectId: params.subjectId,
      status: { in: ["SUCCEEDED", "PARTIALLY_REFUNDED"] },
    },
    orderBy: { createdAt: "desc" },
  });
  if (!payment) return { refunded: false, reason: "no_payment" };

  try {
    const refundId = await refundPayment(payment.id, {
      reason:
        params.trigger === "park_cancellation"
          ? "Автовозврат: отмена парком"
          : "Автовозврат: отмена гостем более чем за 24 часа",
      performedById: "system",
      performedByName: "Система (политика отмены)",
    });
    return { refunded: true, refundId, amount: payment.amount.toString() };
  } catch (err) {
    await log.error(MODULE_SLUG, "Автовозврат не выполнен — требуется ручной разбор", {
      paymentId: payment.id,
      subjectType: params.subjectType,
      subjectId: params.subjectId,
      trigger: params.trigger,
      error: err instanceof Error ? err.message : String(err),
    });
    return { refunded: false, reason: "refund_failed" };
  }
}

// === Reconciliation (страховка от потери вебхука) ===

export async function reconcilePayments(): Promise<ReconcileReport> {
  const report: ReconcileReport = {
    checked: 0,
    transitioned: 0,
    expired: 0,
    errors: 0,
    refundsChecked: 0,
  };
  // Свежие строки не трогаем: их ещё ведёт запрос, который их создал.
  const staleBefore = new Date(Date.now() - 5 * 60_000);

  const stale = await prisma.payment.findMany({
    where: {
      status: { in: [...NON_FINAL_STATUSES] },
      updatedAt: { lt: staleBefore },
    },
    orderBy: { createdAt: "asc" },
    take: 100,
  });

  for (const payment of stale) {
    report.checked += 1;

    // Платёж без providerPaymentId — создание оборвалось между insert и API.
    if (!payment.providerPaymentId) {
      if ((payment.metadata as Record<string, unknown> | null)?.creationRequest) {
        try {
          await resumePaymentCreation(payment);
        } catch {
          report.errors += 1;
        }
        continue;
      }
      if (payment.createdAt < new Date(Date.now() - PENDING_TTL_MINUTES * 60_000)) {
        await markCanceled(payment.id, "create_incomplete");
        report.expired += 1;
      }
      continue;
    }

    try {
      const remote = await yooGetPayment(payment.providerPaymentId);
      assertReservationProviderState(payment, remote);
      const before = payment.status;
      await applyProviderState(payment.id, remote, payment);
      const after = await prisma.payment.findUnique({
        where: { id: payment.id },
        select: { status: true },
      });
      if (after && after.status !== before) report.transitioned += 1;
    } catch (err) {
      if (err instanceof YooKassaError && err.httpStatus === 404) {
        await markCanceled(payment.id, "not_found_at_provider");
        report.expired += 1;
        continue;
      }
      report.errors += 1;
      await log.warn(MODULE_SLUG, "Reconciliation: платёж не сверён", {
        paymentId: payment.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  const staleRefunds = await prisma.paymentRefund.findMany({
    where: { status: "pending", updatedAt: { lt: staleBefore } },
    include: { payment: true },
    orderBy: { createdAt: "asc" },
    take: 100,
  });
  for (const refund of staleRefunds) {
    report.refundsChecked += 1;
    try {
      await settlePendingRefund(refund);
    } catch (err) {
      report.errors += 1;
      await log.warn(MODULE_SLUG, "Reconciliation: возврат не сверён", {
        paymentId: refund.paymentId,
        refundId: refund.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return report;
}

// === Чтение ===

export async function listPayments(query: {
  status?: Payment["status"];
  moduleSlug?: string;
  page: number;
  perPage: number;
}) {
  const where = {
    ...(query.status && { status: query.status }),
    ...(query.moduleSlug && { moduleSlug: query.moduleSlug }),
  };
  const [items, total] = await Promise.all([
    prisma.payment.findMany({
      where,
      include: { refunds: true },
      orderBy: { createdAt: "desc" },
      skip: (query.page - 1) * query.perPage,
      take: query.perPage,
    }),
    prisma.payment.count({ where }),
  ]);
  return { items, total };
}

// === Статус оплаты по броням (для админ-списков и страницы брони) ===

/**
 * Свод набора платежей одной брони в компактный статус.
 * У ps-park на одну бронь может быть несколько платежей (частичная оплата
 * счёта), поэтому агрегируем по всему набору, а не берём последний.
 */
function derivePaymentStatus(payments: Payment[]): BookingPaymentStatus {
  if (payments.length === 0) return "NONE";
  const hasSucceeded = payments.some((p) => p.status === "SUCCEEDED");
  const hasPartial = payments.some((p) => p.status === "PARTIALLY_REFUNDED");
  const hasRefunded = payments.some((p) => p.status === "REFUNDED");
  const hasPending = payments.some(
    (p) => p.status === "PENDING" || p.status === "WAITING_FOR_CAPTURE"
  );

  if (hasRefunded && !hasSucceeded && !hasPartial) return "REFUNDED";
  if (hasPartial || (hasRefunded && hasSucceeded)) return "PARTIALLY_REFUNDED";
  if (hasSucceeded) return "PAID";
  if (hasPending) return "AWAITING";
  return "FAILED"; // остались только CANCELED
}

/** Наиболее релевантный платёж набора для отображения способа/даты/сумм. */
function primaryPayment(payments: Payment[]): Payment | null {
  if (payments.length === 0) return null;
  const order: Payment["status"][] = [
    "SUCCEEDED",
    "PARTIALLY_REFUNDED",
    "REFUNDED",
    "WAITING_FOR_CAPTURE",
    "PENDING",
    "CANCELED",
  ];
  const byRank = [...payments].sort(
    (a, b) => order.indexOf(a.status) - order.indexOf(b.status)
  );
  return byRank[0];
}

function summarize(bookingId: string, payments: Payment[]): BookingPaymentSummary {
  const status = derivePaymentStatus(payments);
  const succeededTotal = payments
    .filter((p) => ["SUCCEEDED", "PARTIALLY_REFUNDED", "REFUNDED"].includes(p.status))
    .reduce((sum, p) => sum + decimalToNumber(p.amount), 0);
  const refundedTotal = payments.reduce(
    (sum, p) => sum + decimalToNumber(p.refundedAmount),
    0
  );
  const primary = primaryPayment(payments);
  return {
    bookingId,
    status,
    amount: succeededTotal.toFixed(2),
    refundedAmount: refundedTotal.toFixed(2),
    paidAt: primary?.paidAt ? primary.paidAt.toISOString() : null,
    paymentMethodType: primary?.paymentMethodType ?? null,
  };
}

/**
 * Батч-агрегация статуса оплаты по списку броней — один запрос по
 * полиморфной связи (индекс @@index([subjectType, subjectId])). Пустой вход —
 * без запроса. Брони без платежей в Map отсутствуют (трактуются как NONE).
 */
export async function getBookingPaymentSummaries(
  bookingIds: string[]
): Promise<Map<string, BookingPaymentSummary>> {
  const result = new Map<string, BookingPaymentSummary>();
  if (bookingIds.length === 0) return result;

  const payments = await prisma.payment.findMany({
    where: { subjectType: "BOOKING", subjectId: { in: bookingIds } },
    orderBy: { createdAt: "asc" },
  });

  const byBooking = new Map<string, Payment[]>();
  for (const payment of payments) {
    const list = byBooking.get(payment.subjectId) ?? [];
    list.push(payment);
    byBooking.set(payment.subjectId, list);
  }
  for (const [bookingId, list] of byBooking) {
    result.set(bookingId, summarize(bookingId, list));
  }
  return result;
}

/** Детальная оплата одной брони (с возвратами) для страницы брони. */
export async function getBookingPaymentDetail(
  bookingId: string
): Promise<BookingPaymentDetail | null> {
  const payments = await prisma.payment.findMany({
    where: { subjectType: "BOOKING", subjectId: bookingId },
    include: { refunds: true },
    orderBy: { createdAt: "asc" },
  });
  if (payments.length === 0) return null;

  const summary = summarize(bookingId, payments);
  return {
    status: summary.status,
    amount: summary.amount,
    refundedAmount: summary.refundedAmount,
    paidAt: summary.paidAt,
    paymentMethodType: summary.paymentMethodType,
    payments,
  };
}

/**
 * Публичный статус платежа для страницы ожидания оплаты.
 * id (cuid) выступает capability-токеном; суммы и внутренние поля не отдаём.
 */
export async function getPublicPaymentStatus(id: string): Promise<PublicPaymentStatus | null> {
  const payment = await prisma.payment.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      confirmationUrl: true,
      moduleSlug: true,
      subjectType: true,
      subjectId: true,
      metadata: true,
    },
  });
  if (!payment) return null;

  // Для заказа кафе экран «Оплачено» показывает номер и состав (без сумм
  // и контактов — id платежа остаётся capability-токеном).
  let order: PublicPaymentStatus["order"] = null;
  if (payment.subjectType === "ORDER") {
    const orderRow = await prisma.order.findUnique({
      where: { id: payment.subjectId },
      select: { id: true, status: true, deliveryTo: true, items: { select: { name: true, quantity: true } } },
    });
    if (orderRow) {
      order = {
        orderNumber: orderRow.id.slice(-6).toUpperCase(),
        deliveryTo: orderRow.deliveryTo,
        items: orderRow.items.map((i) => ({ name: i.name ?? "Позиция", quantity: i.quantity })),
        ...(orderRow.status === "CANCELLED" && { cancelled: true as const }),
      };
    }
  }

  // Предоплата брони: «оплачено» ещё не значит «забронировано» — слот могли
  // отменить раньше. Счёт сессии Плей Парка бронь не подтверждает.
  const reservation =
    payment.subjectType === "BOOKING" &&
    (payment.moduleSlug === "gazebos" || isPSParkReservation(payment));
  const booking = reservation ? await prisma.booking.findUnique({
    where: { id: payment.subjectId }, select: { status: true, deletedAt: true },
  }) : null;

  return {
    id: payment.id,
    status: payment.status,
    confirmationUrl: payment.status === "PENDING" ? payment.confirmationUrl : null,
    moduleSlug: payment.moduleSlug,
    order,
    ...(reservation && {
      reservationStatus: booking && !booking.deletedAt ? booking.status : "CANCELLED",
    }),
  };
}

/** Актуализация статуса по запросу страницы ожидания (fallback к вебхуку). */
export async function pollPayment(id: string): Promise<PublicPaymentStatus | null> {
  const payment = await prisma.payment.findUnique({ where: { id } });
  if (!payment) return null;
  if (
    (NON_FINAL_STATUSES as readonly string[]).includes(payment.status) &&
    payment.providerPaymentId &&
    isYooKassaConfigured()
  ) {
    try {
      const remote = await yooGetPayment(payment.providerPaymentId);
      assertReservationProviderState(payment, remote);
      await applyProviderState(payment.id, remote, payment);
    } catch {
      // провайдер недоступен — отдаём текущее локальное состояние
    }
  }
  return getPublicPaymentStatus(id);
}
