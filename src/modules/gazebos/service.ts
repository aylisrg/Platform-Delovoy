import { prisma } from "@/lib/db";
import { bufferedOverlapWhere, getCleaningBufferMinutes, isSlotBlocked } from "@/modules/booking/cleaning-buffer";
import type { Booking, BookingStatus, Prisma } from "@prisma/client";
import { enqueueNotification } from "@/modules/notifications/queue";
import {
  validateAndSnapshotItems,
  saleBookingItems,
  returnBookingItems,
} from "@/modules/inventory/service";
import type { BookingItemSnapshot } from "@/modules/inventory/types";
import { assertValidTransition, ACTIVE_BOOKING_STATUSES } from "@/modules/booking/state-machine";
import { computeCancellationPenalty } from "@/modules/booking/cancellation";
import { buildCheckInMetadata, buildNoShowMetadata } from "@/modules/booking/checkin";
import { lockSlot, handleOverlapBackstop } from "@/modules/booking/slot-lock";
import { getAnalyticsRange } from "@/modules/booking/analytics-range";
import {
  BOOKING_CHANGED,
  BOOKING_CHANGED_MESSAGE,
  updateUnchangedBooking,
} from "@/modules/booking/write-guard";
import { findLiveBookingPayment } from "@/modules/booking/live-payment";
import { getPrepaidAmount } from "@/modules/booking/prepayment";
import { isHiddenFromStaff } from "@/modules/booking/payment-flow";
import type {
  CancellationPolicy,
  BookingMetadata,
  BookingDiscount,
  BookingPaymentFlow,
} from "@/modules/booking/types";
import {
  DEFAULT_CANCELLATION_POLICY,
  PREPAID_CANCELLATION_POLICY,
  DEFAULT_NO_SHOW_THRESHOLD_MINUTES,
} from "@/modules/booking/types";
import { createOnlinePayment, autoRefundOnCancellation } from "@/modules/payments/service";
import { PaymentError } from "@/modules/payments/types";
import { isYooKassaConfigured } from "@/lib/yookassa/client";
import { receiptsEnabled } from "@/lib/yookassa/receipts";
import { applyDiscount, getMaxDiscountPercent } from "@/modules/booking/discount";
import {
  DOCUMENT_KEYS,
  OfferError,
  buildAcceptance,
  createManageToken,
} from "@/modules/booking/offer";
import { checkRescheduleEligibility, markRescheduleUsed } from "@/modules/booking/manage";
import { RESCHEDULE_WINDOW_DAYS } from "@/modules/booking/cancellation-summary";
import { getResourcePricing, computeGazeboPricing, gazeboBookingRevenue, getCheckoutTotal } from "./pricing";
import { formatTime, getMoscowHour, parseMoscowDateTime } from "@/lib/format";
import { log, logAudit } from "@/lib/logger";
import { upsertClientByPhone } from "@/modules/clients/service";
import type { CheckoutDiscountInput } from "@/modules/booking/validation";
import type { RescheduleBookingInput } from "./validation";
import type {
  CreateBookingInput,
  AcceptanceContext,
  AdminCreateBookingInput,
  CreateResourceInput,
  UpdateResourceInput,
  BookingFilter,
  DayAvailability,
  TimeSlot,
  GazeboResource,
  TimelineData,
  ModuleAnalytics,
} from "./types";

const MODULE_SLUG = "gazebos";

// Operating hours — дефолты, если в Module.config ничего не настроено
// (те же значения, что и в дефолтах GET /api/gazebos/settings).
//
// 11:00–22:30 — режим работы Барбекю Парка по п. 3.4 оферты и Приложению № 1.
// Слоты часовые, поэтому последний начинается в 21:00 и закрывается в 22:00;
// закрывающие полчаса — время на уборку и выезд (п. 6.9 оферты).
const DEFAULT_OPEN_HOUR = 11;
const DEFAULT_CLOSE_HOUR = 22;
const SLOT_DURATION_HOURS = 1;
const DEFAULT_MIN_BOOKING_HOURS = 4;

function pluralHours(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return "час";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return "часа";
  return "часов";
}

export async function getMinBookingHours(): Promise<number> {
  const moduleRecord = await prisma.module.findUnique({ where: { slug: MODULE_SLUG } });
  const config = moduleRecord?.config as Record<string, unknown> | null;
  const val = config?.minBookingHours;
  return typeof val === "number" && val > 0 ? val : DEFAULT_MIN_BOOKING_HOURS;
}

/**
 * Часы работы модуля из настроек (Module.config.openHour/closeHour). Раньше
 * везде был захардкожен `OPEN_HOUR=8/CLOSE_HOUR=23` — форма настроек значения
 * сохраняла, но их никто не читал (#434).
 */
export async function getOpenCloseHours(): Promise<{ openHour: number; closeHour: number }> {
  const moduleRecord = await prisma.module.findUnique({ where: { slug: MODULE_SLUG } });
  const config = moduleRecord?.config as Record<string, unknown> | null;
  const openHour = typeof config?.openHour === "number" ? config.openHour : DEFAULT_OPEN_HOUR;
  const closeHour = typeof config?.closeHour === "number" ? config.closeHour : DEFAULT_CLOSE_HOUR;
  return { openHour, closeHour };
}

/** Границы рабочего дня как строки `"HH:mm"` для сравнения с полями формы. */
function workingHoursWindow(openHour: number, closeHour: number) {
  return {
    openHHMM: `${String(openHour).padStart(2, "0")}:00`,
    closeHHMM: `${String(closeHour).padStart(2, "0")}:00`,
  };
}

/** Диапазон совпадает с полным рабочим днём — выкуп беседки целиком. */
function isFullDayRange(
  startTime: string,
  endTime: string,
  openHour: number,
  closeHour: number
): boolean {
  const { openHHMM, closeHHMM } = workingHoursWindow(openHour, closeHour);
  return startTime === openHHMM && endTime === closeHHMM;
}

/**
 * Часы работы — единственная верхняя граница брони.
 *
 * Максимума длительности больше нет. В оферте его никогда и не было: п. 1.1
 * Приложения № 1 задаёт только минимальный период (4 часа). `maxBookingHours`
 * был техническим артефактом — настройкой, которую форма сохраняла, а ни один
 * сервис не читал; #434 включила её в проверку, и дефолт `8` при рабочем окне
 * 11:00–22:00 молча запретил выкуп беседки на весь день. Это привело к
 * двойному бронированию: клиенту оформили 6 часов вместо дня, а хвост дня
 * система считала свободным и продала другому. Дневной тариф из прайса
 * (`pricing.ts`) сам служит потолком цены, поэтому длинная бронь больше не
 * нуждается в отдельном ограничении.
 *
 * Сравнение строк `"HH:mm"` лексикографическое — `timeRegex` в `validation.ts`
 * гарантирует ведущий ноль. Сравнивать `Date` здесь нельзя: `parseDatetime`
 * уже сдвинул их в UTC, и сверка с локальным часом дала бы сдвиг на 3 часа.
 */
function assertWithinWorkingHours(
  startTime: string,
  endTime: string,
  openHour: number,
  closeHour: number
): { fullDay: boolean } {
  const { openHHMM, closeHHMM } = workingHoursWindow(openHour, closeHour);
  if (startTime < openHHMM || endTime > closeHHMM) {
    throw new BookingError(
      "OUTSIDE_WORKING_HOURS",
      `Время должно быть в пределах ${openHHMM}–${closeHHMM}`
    );
  }
  return { fullDay: isFullDayRange(startTime, endTime, openHour, closeHour) };
}

/**
 * Включена ли публичная бронь беседок с сайта. По умолчанию — да; выключается
 * временно переключателем в настройках модуля (`Module.config.publicBookingEnabled`).
 * Админ-бронь (`createAdminBooking`) от этого флага не зависит.
 */
export async function isPublicBookingEnabled(): Promise<boolean> {
  const moduleRecord = await prisma.module.findUnique({ where: { slug: MODULE_SLUG } });
  const config = moduleRecord?.config as Record<string, unknown> | null;
  return config?.publicBookingEnabled !== false;
}

/**
 * Порог, после которого неотмеченная CONFIRMED-бронь считается неявкой
 * (ручная отметка «Не пришёл» и авто-отметка cron'ом — #440). Раньше был
 * захардкожен `30` в 7 местах (обоих модулей + cron), хотя общая константа
 * `DEFAULT_NO_SHOW_THRESHOLD_MINUTES` уже существовала и настройка была
 * задумана per-module через `Module.config`.
 */
export async function getNoShowThresholdMinutes(): Promise<number> {
  const moduleRecord = await prisma.module.findUnique({ where: { slug: MODULE_SLUG } });
  const config = moduleRecord?.config as Record<string, unknown> | null;
  const val = config?.noShowThresholdMinutes;
  return typeof val === "number" && val > 0 ? val : DEFAULT_NO_SHOW_THRESHOLD_MINUTES;
}

// === RESOURCES ===

export async function listResources(activeOnly = true): Promise<GazeboResource[]> {
  return prisma.resource.findMany({
    where: {
      moduleSlug: MODULE_SLUG,
      deletedAt: null,
      ...(activeOnly && { isActive: true }),
    },
    orderBy: { name: "asc" },
  });
}

export async function getResource(id: string) {
  return prisma.resource.findFirst({
    where: { id, moduleSlug: MODULE_SLUG, deletedAt: null },
  });
}

export async function createResource(input: CreateResourceInput) {
  return prisma.resource.create({
    data: {
      moduleSlug: MODULE_SLUG,
      name: input.name,
      description: input.description,
      capacity: input.capacity,
      pricePerHour: input.pricePerHour,
      metadata: input.metadata ? JSON.parse(JSON.stringify(input.metadata)) : undefined,
    },
  });
}

export async function updateResource(id: string, input: UpdateResourceInput) {
  return prisma.resource.update({
    where: { id },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.capacity !== undefined && { capacity: input.capacity }),
      ...(input.pricePerHour !== undefined && { pricePerHour: input.pricePerHour }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
      ...(input.metadata !== undefined && {
        metadata: JSON.parse(JSON.stringify(input.metadata)),
      }),
    },
  });
}

// === BOOKINGS ===

export async function listBookings(filter?: BookingFilter) {
  const where = {
    moduleSlug: MODULE_SLUG,
    deletedAt: null,
    ...(filter?.status && { status: filter.status }),
    ...(filter?.resourceId && { resourceId: filter.resourceId }),
    ...(filter?.userId && { userId: filter.userId }),
    ...(filter?.dateFrom || filter?.dateTo
      ? {
          date: {
            ...(filter?.dateFrom && { gte: new Date(filter.dateFrom) }),
            ...(filter?.dateTo && { lte: new Date(`${filter.dateTo}T23:59:59.999Z`) }),
          },
        }
      : {}),
  };

  const [bookings, total] = await Promise.all([
    prisma.booking.findMany({
      where,
      orderBy: { date: "asc" },
      take: 100,
    }),
    prisma.booking.count({ where }),
  ]);

  return { bookings, total };
}

export async function getBooking(id: string) {
  return prisma.booking.findFirst({
    where: { id, moduleSlug: MODULE_SLUG, deletedAt: null },
  });
}

export async function createBooking(
  userId: string | null,
  input: CreateBookingInput,
  acceptanceContext: AcceptanceContext = { ip: null, userAgent: null }
) {
  const { resourceId, date, startTime, endTime, guestCount, comment, items, guestName, guestPhone } = input;

  // Публичная бронь может быть временно закрыта (админ-бронь не затрагивается).
  if (!(await isPublicBookingEnabled())) {
    throw new BookingError(
      "BOOKING_DISABLED",
      "Онлайн-бронирование временно недоступно. Пожалуйста, свяжитесь с нами по телефону."
    );
  }

  // Guest checkout: when there's no authenticated user, guestName + guestPhone are required
  // so the manager has something to contact the booker with.
  if (!userId) {
    if (!guestName || !guestPhone) {
      throw new BookingError(
        "GUEST_CONTACTS_REQUIRED",
        "Для бронирования без регистрации укажите имя и телефон"
      );
    }
    // E-mail у гостя обязателен: подтверждение бронирования с номером редакции
    // оферты и ссылкой на управление бронью доставлять больше некуда
    // (п. 4.6 оферты, ТЗ §7). У залогиненного адрес берётся из профиля.
    // Гость приходит только с публичной веб-формы — у бота и Mini App
    // пользователь всегда авторизован.
    if (!input.email) {
      throw new BookingError(
        "GUEST_EMAIL_REQUIRED",
        "Укажите e-mail — на него придёт подтверждение бронирования"
      );
    }
  }

  // Акцепт собираем ДО создания брони: если действующая редакция сменилась,
  // пока клиент читал документ, бронь создавать нельзя — он согласился с
  // условиями, которых больше нет.
  //
  // Поверхности без экрана акцепта (бот, Mini App) приходят сюда без него —
  // бронь заведётся, но ссылки на оплату не получит (см. ниже).
  let acceptance: Awaited<ReturnType<typeof buildAcceptance>> | null = null;
  if (input.acceptOffer) {
    try {
      acceptance = await buildAcceptance(DOCUMENT_KEYS.gazebosOffer, {
        offerVersionSlug: input.offerVersionSlug ?? "",
        acceptMarketing: input.acceptMarketing === true,
        ip: acceptanceContext.ip,
        userAgent: acceptanceContext.userAgent,
      });
    } catch (err) {
      if (err instanceof OfferError) throw new BookingError(err.code, err.message);
      throw err;
    }
  }

  // Онлайн-оплата: контакт для чека 54-ФЗ (email или телефон) должен быть
  // известен ДО создания брони — иначе гость уходит на оплату, которую
  // невозможно провести.
  const paymentContact = await resolvePaymentContact(userId, input.email, guestPhone);
  if (
    isYooKassaConfigured() &&
    receiptsEnabled() &&
    !paymentContact.email &&
    !paymentContact.phone
  ) {
    throw new BookingError(
      "PAYMENT_CONTACT_REQUIRED",
      "Для онлайн-оплаты укажите email или телефон"
    );
  }

  // Verify resource exists and is active
  const resource = await prisma.resource.findFirst({
    where: { id: resourceId, moduleSlug: MODULE_SLUG, isActive: true },
  });
  if (!resource) {
    throw new BookingError("RESOURCE_NOT_FOUND", "Беседка не найдена или неактивна");
  }

  // Check guest count vs capacity
  if (guestCount && resource.capacity && guestCount > resource.capacity) {
    throw new BookingError(
      "CAPACITY_EXCEEDED",
      `Максимальная вместимость: ${resource.capacity} человек`
    );
  }

  // Parse dates
  const bookingDate = new Date(date);
  const start = parseDatetime(date, startTime);
  const end = parseDatetime(date, endTime);

  // Сравниваем момент начала, а не календарную дату: дата в UTC отставала бы от
  // московской до 03:00, а уже прошедшие часы сегодняшнего дня продавались бы.
  if (start <= new Date()) {
    throw new BookingError("DATE_IN_PAST", "Нельзя бронировать на прошедшее время");
  }

  // Единственная верхняя граница — часы работы. Раньше не проверялись нигде,
  // кроме переноса: через API проходила бронь хоть на 03:00.
  const { openHour, closeHour } = await getOpenCloseHours();
  const { fullDay } = assertWithinWorkingHours(startTime, endTime, openHour, closeHour);

  // Минимальная длительность брони (п. 1.1 Приложения № 1 оферты).
  const minHours = await getMinBookingHours();
  const durationHours = (end.getTime() - start.getTime()) / 3_600_000;
  if (durationHours < minHours) {
    throw new BookingError(
      "DURATION_BELOW_MIN",
      `Минимальное бронирование — ${minHours} ${pluralHours(minHours)}`
    );
  }

  // Validate items and build snapshot (no stock deduction yet — only on CONFIRMED).
  // Делается до транзакции: ходит в БД за товарами и к слоту отношения не имеет,
  // а держать блокировку слота на время этих запросов незачем.
  let itemSnapshots: BookingItemSnapshot[] = [];
  let itemsTotal = 0;
  if (items && items.length > 0) {
    const result = await validateAndSnapshotItems(items);
    itemSnapshots = result.snapshots;
    itemsTotal = result.itemsTotal;
  }

  const pricing = computeGazeboPricing(
    start,
    end,
    date,
    resource.metadata,
    resource.pricePerHour ? Number(resource.pricePerHour) : null,
    itemsTotal
  );

  // Конфликт-чек и запись — в одной транзакции под блокировкой слота, иначе
  // два одновременных запроса на популярный слот оба видят «свободно» (#429).
  const bufferMinutes = await getCleaningBufferMinutes(MODULE_SLUG);
  const booking = await prisma.$transaction(async (tx) => {
    await lockSlot(tx, MODULE_SLUG, resourceId, bookingDate);

    const conflict = await tx.booking.findFirst({
      where: {
        moduleSlug: MODULE_SLUG,
        deletedAt: null,
        resourceId,
        status: { in: ACTIVE_BOOKING_STATUSES },
        date: bookingDate,
        // Клиентская бронь: учитываем буфер на уборку (#1067).
        OR: [bufferedOverlapWhere(start, end, bufferMinutes)],
      },
    });

    if (conflict) {
      throw new BookingError("BOOKING_CONFLICT", "Это время уже занято");
    }

    return tx.booking.create({
      data: {
        moduleSlug: MODULE_SLUG,
        resourceId,
        userId,
        // For guest bookings, store contact info on the row itself so managers
        // can reach out. For authed users this stays NULL.
        clientName: userId ? null : guestName,
        clientPhone: userId ? null : guestPhone,
        date: bookingDate,
        startTime: start,
        endTime: end,
        status: "PENDING",
        // Доказательственный слой: что именно клиент принял, когда и откуда.
        ...(acceptance ?? {}),
        metadata: {
          ...(guestCount && { guestCount }),
          ...(comment && { comment }),
          // У гостя нет профиля: без сохранённого адреса некуда отправить
          // чек, подтверждение и ссылку на управление бронью.
          ...(input.email && { email: input.email }),
          ...(itemSnapshots.length > 0 && {
            items: itemSnapshots,
            itemsTotal: itemsTotal.toFixed(2),
          }),
          basePrice: pricing.basePrice,
          pricePerHour: pricing.pricePerHour,
          totalPrice: pricing.totalPrice,
          // Считалось и выбрасывалось. Без этих двух флагов «весь день» и
          // «применён дневной тариф» постфактум неотличимы от обычной брони.
          appliedDayRate: pricing.appliedDayRate,
          fullDay,
        },
      },
    });
  }).catch(async (err) => {
    if (await handleOverlapBackstop(err, MODULE_SLUG, resourceId)) {
      throw new BookingError("BOOKING_CONFLICT", "Это время уже занято");
    }
    throw err;
  });

  // Токен страницы управления бронью выводится из id брони, поэтому ставится
  // после вставки. В БД ложится только его SHA-256 — по нему идёт обратный
  // поиск брони, а сам токен восстанавливается из id и секрета там, где нужен
  // (письмо-подтверждение, ответ боту).
  const manageToken = createManageToken(booking.id);
  if (manageToken) {
    await prisma.booking.update({
      where: { id: booking.id },
      data: { manageTokenHash: manageToken.hash },
    });
  } else {
    // Секрет самообслуживания не настроен — бронь живёт, ссылка не работает.
    await log.warn(
      MODULE_SLUG,
      "Бронь создана без токена управления: не задан BOOKING_MANAGE_SECRET / AUTH_SECRET",
      { bookingId: booking.id }
    );
  }

  const notifyCreated = (paymentFlow: BookingPaymentFlow) =>
    enqueueNotification({
      type: "booking.created",
      moduleSlug: MODULE_SLUG,
      entityId: booking.id,
      userId: userId ?? undefined,
      actor: "client",
      // Бронь ждёт оплаты на сайте — смене делать нечего. Персонал узнает о
      // ней, когда она оплачена (payments/subjects/booking.ts), а брошенная
      // оплата не оставит у него пары «новая бронь → отменена».
      ...(paymentFlow === "online" && { staffAudience: "none" as const }),
      data: { resourceName: resource.name, date, startTime, endTime, paymentFlow },
    });

  // === 100 % онлайн-предоплата (YooKassa) ===
  // Бронь ждёт денег в PENDING: CONFIRMED придёт из вебхука payment.succeeded,
  // неоплаченная бронь отменяется по TTL платежа (reconciliation-cron).
  // Без настроенной ЮKassa работает прежний поток: менеджер подтверждает вручную.
  //
  // Без акцепта ссылку на оплату не выдаём ни при каких условиях: оплата и есть
  // акцепт (п. 4.3 оферты), а акцептовать документ, которого не видел, нельзя.
  // Такие брони оплачиваются на /booking/[token], где условия показываются.
  //
  // Уведомление о брони уходит после попытки оплаты: от её исхода зависит, что
  // написать клиенту и нужно ли что-то делать администратору.
  let payment: { id: string; confirmationUrl: string | null } | null = null;
  try {
    if (acceptance) {
      payment = await createBookingPayment(booking.id, { cancelOnDataError: true });
    }
  } catch (err) {
    // BookingError — платёж с битыми данными, бронь уже отменена: сообщать не
    // о чем. Любая другая ошибка оставляет бронь в PENDING — пусть её увидят.
    if (!(err instanceof BookingError)) notifyCreated("manual");
    throw err;
  }

  const paymentFlow: BookingPaymentFlow = payment
    ? "online"
    : !acceptance && manageToken && isYooKassaConfigured()
      ? "link"
      : "manual";
  if (paymentFlow === "online") {
    // Ссылка на оплату ещё не ушла клиенту (она в ответе этого же запроса),
    // поэтому параллельной записи metadata из вебхука здесь быть не может.
    // Сбой записи не роняет бронь с уже созданным платежом: без флага смена
    // просто узнает об отмене за неоплату, как раньше.
    try {
      await prisma.booking.update({
        where: { id: booking.id, status: "PENDING" },
        data: {
          metadata: {
            ...((booking.metadata as BookingMetadata | null) ?? {}),
            paymentFlow,
          } as import("@prisma/client").Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      await log.warn(MODULE_SLUG, "Не записан paymentFlow брони", {
        bookingId: booking.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  notifyCreated(paymentFlow);

  // Сырой токен наружу отдаём ровно один раз — вызывающий код кладёт его в
  // письмо-подтверждение. В ответ публичного API он не попадает.
  return { ...booking, payment, manageToken: manageToken?.token ?? null };
}

/**
 * Создаёт платёж ЮKassa по существующей брони.
 *
 * Отдельная функция, потому что оплата начинается с двух сторон: сразу после
 * акцепта в веб-форме и позже — со страницы /booking/[token], куда приходит
 * клиент с бронью от оператора, бота или Mini App. Цена берётся из снапшота в
 * `metadata.totalPrice`: она зафиксирована на момент акцепта (п. 5.1 оферты),
 * пересчитывать её по действующему прайсу нельзя.
 *
 * Возвращает `null`, когда платить нечего или провайдер недоступен — бронь
 * остаётся в PENDING и её подтвердит менеджер (graceful degradation).
 */
export async function createBookingPayment(
  bookingId: string,
  options: { cancelOnDataError?: boolean } = {}
): Promise<{ id: string; confirmationUrl: string | null } | null> {
  if (!isYooKassaConfigured()) return null;

  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, moduleSlug: MODULE_SLUG, deletedAt: null },
  });
  if (!booking) throw new BookingError("BOOKING_NOT_FOUND", "Бронирование не найдено");

  const metadata = (booking.metadata as BookingMetadata | null) ?? {};
  const amount = Number(metadata.totalPrice ?? 0);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  // Сразу после создания брони ссылок ещё нет — искать нечего.
  if (!options.cancelOnDataError) {
    const live = await findLiveBookingPayment(booking.id, amount);
    if (live) return { id: live.id, confirmationUrl: live.confirmationUrl };
  }

  const resource = await prisma.resource.findUnique({
    where: { id: booking.resourceId },
    select: { name: true },
  });
  const contact = await resolvePaymentContact(
    booking.userId,
    metadata.email,
    booking.clientPhone ?? undefined
  );
  const date = booking.date.toISOString().split("T")[0];
  const startTime = formatTime(booking.startTime);
  const endTime = formatTime(booking.endTime);
  const resourceName = resource?.name ?? "Беседка";

  try {
    const created = await createOnlinePayment({
      subjectType: "BOOKING",
      subjectId: booking.id,
      moduleSlug: MODULE_SLUG,
      amount,
      description: `Беседка: ${resourceName}, ${date} ${startTime}–${endTime}`,
      userId: booking.userId,
      customerEmail: contact.email,
      customerPhone: contact.phone,
      receiptItems: [
        {
          description: `Аренда беседки: ${resourceName}, ${date}`,
          amount,
          paymentMode: "full_prepayment",
        },
      ],
      returnUrl: `${appBaseUrl()}/payments/{paymentId}`,
      metadata: { bookingId: booking.id },
    });
    return { id: created.id, confirmationUrl: created.confirmationUrl };
  } catch (err) {
    if (err instanceof PaymentError && err.code === "PAYMENT_CREATE_FAILED") {
      // Провайдер недоступен — бронь остаётся в PENDING, подтвердит менеджер
      // (graceful degradation, план § 8). Ошибка уже залогирована в payments.
      return null;
    }
    if (err instanceof PaymentError) {
      // Проблема с данными платежа. Сразу после создания брони она без оплаты
      // не имеет смысла — отменяем; на повторной оплате со страницы управления
      // бронь трогать нельзя, там клиент просто увидит ошибку.
      if (options.cancelOnDataError) {
        await prisma.booking.update({
          where: { id: booking.id },
          data: { status: "CANCELLED", cancelReason: "Оплата не оформлена" },
        });
      }
      throw new BookingError(err.code, err.message);
    }
    throw err;
  }
}

/** Базовый URL приложения для return_url платёжной страницы. */
function appBaseUrl(): string {
  return process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000";
}

/**
 * Контакт плательщика для чека 54-ФЗ: приоритет — явно переданный email,
 * затем профиль пользователя; у гостей — телефон из формы.
 */
async function resolvePaymentContact(
  userId: string | null,
  inputEmail?: string,
  guestPhone?: string
): Promise<{ email: string | null; phone: string | null }> {
  if (!userId) {
    return { email: inputEmail ?? null, phone: guestPhone ?? null };
  }
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, phone: true },
  });
  return { email: inputEmail ?? user?.email ?? null, phone: user?.phone ?? null };
}

/**
 * Admin creates a booking on behalf of a client.
 * Booking is auto-CONFIRMED since admin is creating it.
 * Client info stored in metadata (no user account required).
 */
export async function createAdminBooking(adminId: string, input: AdminCreateBookingInput) {
  const { resourceId, date, startTime, endTime, guestCount, comment, clientName, clientPhone, email, items } = input;

  const resource = await prisma.resource.findFirst({
    where: { id: resourceId, moduleSlug: MODULE_SLUG, isActive: true },
  });
  if (!resource) {
    throw new BookingError("RESOURCE_NOT_FOUND", "Беседка не найдена или неактивна");
  }

  if (guestCount && resource.capacity && guestCount > resource.capacity) {
    throw new BookingError(
      "CAPACITY_EXCEEDED",
      `Максимальная вместимость: ${resource.capacity} человек`
    );
  }

  const bookingDate = new Date(date);
  const start = parseDatetime(date, startTime);
  const end = parseDatetime(date, endTime);

  if (bookingDate < new Date(new Date().toISOString().split("T")[0])) {
    throw new BookingError("DATE_IN_PAST", "Нельзя бронировать на прошедшую дату");
  }

  // Часы работы — та же граница, что и у публичной брони. Менеджеру послаблений
  // не даём: смысл проверки в том, чтобы беседку нельзя было занять вне смены.
  const { openHour: openHourAdmin, closeHour: closeHourAdmin } = await getOpenCloseHours();
  const { fullDay: fullDayAdmin } = assertWithinWorkingHours(
    startTime,
    endTime,
    openHourAdmin,
    closeHourAdmin
  );

  // Минимальная длительность брони (п. 1.1 Приложения № 1 оферты).
  const minHoursAdmin = await getMinBookingHours();
  const durationHoursAdmin = (end.getTime() - start.getTime()) / 3_600_000;
  if (durationHoursAdmin < minHoursAdmin) {
    throw new BookingError(
      "DURATION_BELOW_MIN",
      `Минимальное бронирование — ${minHoursAdmin} ${pluralHours(minHoursAdmin)}`
    );
  }

  const conflict = await prisma.booking.findFirst({
    where: {
      moduleSlug: MODULE_SLUG,
      deletedAt: null,
      resourceId,
      status: { in: ACTIVE_BOOKING_STATUSES },
      date: bookingDate,
      OR: [{ startTime: { lt: end }, endTime: { gt: start } }],
    },
  });

  if (conflict) {
    throw new BookingError("BOOKING_CONFLICT", "Это время уже занято");
  }

  // Дедупликация гостя по E.164-телефону — тот же паттерн, что в ps-park
  // (ADR F4): без этого каждая телефонная бронь плодит новую карточку в CRM.
  const { id: clientUserId } = await upsertClientByPhone(clientPhone, {
    name: clientName,
    source: "gazebos_booking",
  });

  // Validate items snapshot (admin booking is auto-CONFIRMED, so deduct immediately)
  let itemSnapshots: BookingItemSnapshot[] = [];
  let itemsTotal = 0;
  if (items && items.length > 0) {
    const result = await validateAndSnapshotItems(items);
    itemSnapshots = result.snapshots;
    itemsTotal = result.itemsTotal;
  }

  const adminPricing = computeGazeboPricing(
    start,
    end,
    date,
    resource.metadata,
    resource.pricePerHour ? Number(resource.pricePerHour) : null,
    itemsTotal
  );

  // Admin booking is auto-CONFIRMED, so deduct inventory atomically
  const booking = await prisma.$transaction(async (tx) => {
    // Авторитетный конфликт-чек: под блокировкой слота и в одной транзакции с
    // записью. Предварительный чек выше её не заменяет — между ним и этим местом
    // успевает вклиниться параллельный запрос (#429).
    await lockSlot(tx, MODULE_SLUG, resourceId, bookingDate);

    const raced = await tx.booking.findFirst({
      where: {
        moduleSlug: MODULE_SLUG,
        deletedAt: null,
        resourceId,
        status: { in: ACTIVE_BOOKING_STATUSES },
        date: bookingDate,
        OR: [{ startTime: { lt: end }, endTime: { gt: start } }],
      },
    });

    if (raced) {
      throw new BookingError("BOOKING_CONFLICT", "Это время уже занято");
    }

    const b = await tx.booking.create({
      data: {
        moduleSlug: MODULE_SLUG,
        resourceId,
        userId: clientUserId,
        managerId: adminId,
        date: bookingDate,
        startTime: start,
        endTime: end,
        status: "CONFIRMED",
        clientName,
        clientPhone,
        metadata: {
          bookedByAdmin: true,
          ...(guestCount && { guestCount }),
          ...(comment && { comment }),
          ...(email && { email }),
          ...(itemSnapshots.length > 0 && {
            items: itemSnapshots,
            itemsTotal: itemsTotal.toFixed(2),
          }),
          basePrice: adminPricing.basePrice,
          pricePerHour: adminPricing.pricePerHour,
          totalPrice: adminPricing.totalPrice,
          appliedDayRate: adminPricing.appliedDayRate,
          fullDay: fullDayAdmin,
        },
      },
    });

    if (itemSnapshots.length > 0) {
      await saleBookingItems(tx, b.id, MODULE_SLUG, itemSnapshots, adminId);
    }

    return b;
  }).catch(async (err) => {
    if (await handleOverlapBackstop(err, MODULE_SLUG, resourceId)) {
      throw new BookingError("BOOKING_CONFLICT", "Это время уже занято");
    }
    throw err;
  });

  enqueueNotification({
    type: "booking.confirmed",
    moduleSlug: MODULE_SLUG,
    entityId: booking.id,
    userId: clientUserId,
    actor: "admin",
    data: { resourceName: resource.name, date, startTime, endTime },
  });

  // Отдельное канал-only событие (#437): booking.confirmed выше не постится в
  // канал смены (шаблон убран, чтобы не дублировать booking.paid), поэтому
  // брони по телефону иначе никогда бы туда не попадали.
  enqueueNotification({
    type: "booking.admin_created",
    moduleSlug: MODULE_SLUG,
    entityId: booking.id,
    userId: clientUserId,
    actor: "admin",
    data: {
      resourceName: resource.name,
      date,
      startTime,
      endTime,
      clientName,
      clientPhone,
      bookingId: booking.id,
    },
  });

  return booking;
}

/**
 * Перенос/редактирование существующей брони админом: время, дата, ресурс,
 * контакт клиента, число гостей. Все поля опциональны (по умолчанию — текущие).
 *
 * При изменении времени/даты/ресурса:
 *  - проверяет часы работы, мин. длительность и конфликт (исключая саму бронь),
 *  - пересчитывает цену через `computeGazeboPricing` (учёт выходных),
 *  - ОБЯЗАТЕЛЬНО пишет запись в AuditLog (`booking.reschedule`) + историю правок
 *    в `metadata.edits` (before/after).
 */
export async function rescheduleBooking(
  bookingId: string,
  input: RescheduleBookingInput,
  managerId: string
) {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, moduleSlug: MODULE_SLUG, deletedAt: null },
  });
  if (!booking) {
    throw new BookingError("BOOKING_NOT_FOUND", "Бронирование не найдено");
  }

  const EDITABLE: BookingStatus[] = ["PENDING", "CONFIRMED", "CHECKED_IN"];
  if (!EDITABLE.includes(booking.status)) {
    throw new BookingError(
      "BOOKING_NOT_EDITABLE",
      "Редактировать можно только активные брони (не завершённые и не отменённые)"
    );
  }

  // Текущие значения как строки — дефолты для незаданных полей.
  const curDate = booking.date.toISOString().split("T")[0];
  const curStart = formatTime(booking.startTime);
  const curEnd = formatTime(booking.endTime);

  const effResourceId = input.resourceId ?? booking.resourceId;
  const effDate = input.date ?? curDate;
  const effStart = input.startTime ?? curStart;
  const effEnd = input.endTime ?? curEnd;

  const resource = await prisma.resource.findFirst({
    where: { id: effResourceId, moduleSlug: MODULE_SLUG },
  });
  if (!resource) {
    throw new BookingError("RESOURCE_NOT_FOUND", "Беседка не найдена");
  }

  // Часы работы из настроек модуля + начало раньше конца.
  //
  // Проверяем часы только когда время или дата действительно меняются. Смысл
  // проверки — не дать ПОСТАВИТЬ бронь вне смены; наказывать за исторические
  // данные она не должна. Иначе после сужения часов работы менеджер не смог бы
  // сохранить даже правку имени гостя в брони, оформленной по старому окну.
  // Перенос на другую беседку без смены времени проверку тоже не запускает:
  // бронь уже существует, а заменить сломавшуюся беседку смене нужно уметь.
  const timeChanged =
    effDate !== curDate || effStart !== curStart || effEnd !== curEnd;
  const { openHour, closeHour } = await getOpenCloseHours();
  if (timeChanged) {
    assertWithinWorkingHours(effStart, effEnd, openHour, closeHour);
  }
  const fullDay = isFullDayRange(effStart, effEnd, openHour, closeHour);
  if (effStart >= effEnd) {
    throw new BookingError(
      "INVALID_TIME_RANGE",
      "Время начала должно быть раньше окончания"
    );
  }

  const start = parseDatetime(effDate, effStart);
  const end = parseDatetime(effDate, effEnd);

  // Минимум, как и часы работы, проверяем только при смене времени: бронь,
  // оформленная до изменения настройки, не должна мешать правке контакта.
  const minHours = await getMinBookingHours();
  const durationHours = (end.getTime() - start.getTime()) / 3_600_000;
  if (timeChanged && durationHours < minHours) {
    throw new BookingError(
      "DURATION_BELOW_MIN",
      `Минимальное бронирование — ${minHours} ${pluralHours(minHours)}`
    );
  }

  const meta = (booking.metadata as Record<string, unknown> | null) ?? {};

  // Вместимость при изменении числа гостей / ресурса.
  const effGuestCount =
    input.guestCount ??
    (typeof meta.guestCount === "number" ? meta.guestCount : undefined);
  if (effGuestCount && resource.capacity && effGuestCount > resource.capacity) {
    throw new BookingError(
      "CAPACITY_EXCEEDED",
      `Максимальная вместимость: ${resource.capacity} человек`
    );
  }

  const timeOrResourceChanged =
    effResourceId !== booking.resourceId ||
    effDate !== curDate ||
    effStart !== curStart ||
    effEnd !== curEnd;

  // Пересчёт цены (учёт выходных) при изменении времени/даты/ресурса.
  const itemsTotal = Number(meta.itemsTotal ?? 0) || 0;
  const pricing = timeOrResourceChanged
    ? computeGazeboPricing(
        start,
        end,
        effDate,
        resource.metadata,
        resource.pricePerHour ? Number(resource.pricePerHour) : null,
        itemsTotal
      )
    : null;

  const before = {
    date: curDate,
    startTime: curStart,
    endTime: curEnd,
    resourceId: booking.resourceId,
  };
  const after = {
    date: effDate,
    startTime: effStart,
    endTime: effEnd,
    resourceId: effResourceId,
  };

  const prevEdits = Array.isArray(meta.edits) ? meta.edits : [];
  const newMeta: Record<string, unknown> = {
    ...meta,
    ...(input.guestCount !== undefined && { guestCount: input.guestCount }),
    ...(pricing && {
      basePrice: pricing.basePrice,
      pricePerHour: pricing.pricePerHour,
      totalPrice: pricing.totalPrice,
      appliedDayRate: pricing.appliedDayRate,
      fullDay,
    }),
    edits: [
      ...prevEdits,
      { at: new Date().toISOString(), by: managerId, before, after },
    ],
  };

  // Конфликт с ДРУГИМИ бронями того же ресурса (саму себя исключаем) — под
  // блокировкой слота и в одной транзакции с записью: перенос на популярное время
  // гоняется с созданием брони ровно так же, как создание с созданием (#429).
  // Блокируется целевой слот; исходный не нужен — освобождение места конфликта
  // ни у кого не вызывает.
  const updated = await prisma.$transaction(async (tx) => {
    if (timeOrResourceChanged) {
      await lockSlot(tx, MODULE_SLUG, effResourceId, new Date(effDate));

      const conflict = await tx.booking.findFirst({
        where: {
          moduleSlug: MODULE_SLUG,
          deletedAt: null,
          resourceId: effResourceId,
          id: { not: bookingId },
          status: { in: ACTIVE_BOOKING_STATUSES },
          date: new Date(effDate),
          OR: [{ startTime: { lt: end }, endTime: { gt: start } }],
        },
      });
      if (conflict) {
        throw new BookingError("BOOKING_CONFLICT", "Это время уже занято");
      }
    }

    return writeBookingSnapshot(tx, booking, {
      resourceId: effResourceId,
      date: new Date(effDate),
      startTime: start,
      endTime: end,
      ...(input.clientName !== undefined && { clientName: input.clientName }),
      ...(input.clientPhone !== undefined && { clientPhone: input.clientPhone }),
      metadata: JSON.parse(JSON.stringify(newMeta)),
    });
  }).catch(async (err) => {
    if (await handleOverlapBackstop(err, MODULE_SLUG, effResourceId)) {
      throw new BookingError("BOOKING_CONFLICT", "Это время уже занято");
    }
    throw err;
  });

  // ОБЯЗАТЕЛЬНАЯ запись о правке (особенно при смене времени).
  await logAudit(managerId, "booking.reschedule", "Booking", bookingId, {
    moduleSlug: MODULE_SLUG,
    before,
    after,
    ...(pricing && { newTotalPrice: pricing.totalPrice }),
    ...(input.clientName !== undefined && { clientNameChanged: true }),
    ...(input.clientPhone !== undefined && { clientPhoneChanged: true }),
  });

  // Клиент и выделенный Telegram-канал узнают о переносе так же, как о других
  // изменениях статуса (#433) — до фикса тут не было ни одного enqueueNotification.
  if (timeOrResourceChanged) {
    enqueueNotification({
      type: "booking.rescheduled",
      moduleSlug: MODULE_SLUG,
      entityId: bookingId,
      userId: booking.userId ?? undefined,
      actor: "admin",
      data: {
        bookingId,
        resourceName: resource.name,
        date: effDate,
        startTime: effStart,
        endTime: effEnd,
        dateISO: effDate,
        oldDate: curDate,
        oldStartTime: curStart,
        oldEndTime: curEnd,
        clientName: booking.clientName ?? undefined,
      },
    });
  }

  return updated;
}

/** Не даёт записать поверх брони, которую успели изменить после чтения. */
async function writeBookingSnapshot(
  db: Pick<Prisma.TransactionClient, "booking">,
  booking: Booking,
  data: Prisma.BookingUncheckedUpdateInput
): Promise<Booking> {
  const updated = await updateUnchangedBooking(db, booking, data);
  if (!updated) throw new BookingError(BOOKING_CHANGED, BOOKING_CHANGED_MESSAGE);
  return updated;
}

export async function updateBookingStatus(
  id: string,
  status: BookingStatus,
  managerId?: string,
  cancelReason?: string,
  cashAmount?: number,
  cardAmount?: number,
  discountInput?: CheckoutDiscountInput,
  actorRole: import("@/modules/booking/state-machine").ActorRole = "MANAGER"
) {
  const booking = await prisma.booking.findFirst({
    where: { id, moduleSlug: MODULE_SLUG, deletedAt: null },
  });

  if (!booking) {
    throw new BookingError("BOOKING_NOT_FOUND", "Бронирование не найдено");
  }

  try {
    assertValidTransition({
      currentStatus: booking.status,
      targetStatus: status,
      actorRole,
      now: new Date(),
      startTime: booking.startTime,
      noShowThresholdMinutes: await getNoShowThresholdMinutes(),
    });
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    throw new BookingError(e.code ?? "INVALID_STATUS_TRANSITION", e.message ?? "Недопустимый переход");
  }

  // Заезд и неявка — не просто смена статуса: им нужны отметка времени в
  // metadata и проверка, что слот неявки не отдали другому гостю. Здесь же
  // клиенту ушло бы «бронь завершена».
  if (managerId && status === "CHECKED_IN") return checkInBooking(id, managerId);
  if (managerId && status === "NO_SHOW") return markNoShow(id, managerId);

  const resource = await prisma.resource.findUnique({
    where: { id: booking.resourceId },
  });

  // Extract booking items snapshot from metadata
  const metadata = booking.metadata as Record<string, unknown> | null;
  const items = (metadata?.items ?? []) as BookingItemSnapshot[];
  // Guest bookings have no userId — a manager must always be the actor here.
  // Authed user paths still let the owner be the performer.
  const performedById = managerId ?? booking.userId;
  if (!performedById) {
    throw new BookingError(
      "NO_ACTOR",
      "Для изменения статуса guest-брони требуется менеджер"
    );
  }

  let updated;

  if (status === "CONFIRMED" && items.length > 0) {
    updated = await prisma.$transaction(async (tx) => {
      const b = await writeBookingSnapshot(tx, booking, {
        status,
        ...(managerId && { managerId }),
      });
      await saleBookingItems(tx, id, MODULE_SLUG, items, performedById);
      return b;
    });
  } else if (
    status === "CANCELLED" &&
    booking.status === "CONFIRMED" &&
    items.length > 0
  ) {
    updated = await prisma.$transaction(async (tx) => {
      const b = await writeBookingSnapshot(tx, booking, {
        status,
        ...(managerId && { managerId }),
        ...(cancelReason && { cancelReason }),
      });
      await returnBookingItems(tx, id, MODULE_SLUG, items, performedById);
      return b;
    });
  } else if (status === "COMPLETED") {
    // === CHECKOUT with optional discount + payment gate ===
    const existingMeta = (booking.metadata as BookingMetadata | null) ?? {};
    const originalTotal = getCheckoutTotal(booking, resource?.pricePerHour);
    let discountData: BookingDiscount | undefined;

    if (discountInput && discountInput.discountPercent > 0) {
      const maxPercent = await getMaxDiscountPercent(MODULE_SLUG);
      if (discountInput.discountPercent > maxPercent) {
        throw new BookingError(
          "DISCOUNT_EXCEEDS_LIMIT",
          `Максимальная скидка для этого модуля: ${maxPercent}%`
        );
      }

      const { discountAmount, finalAmount } = applyDiscount(originalTotal, discountInput.discountPercent);

      discountData = {
        percent: discountInput.discountPercent,
        amount: discountAmount.toFixed(2),
        originalAmount: originalTotal.toFixed(2),
        finalAmount: finalAmount.toFixed(2),
        reason: discountInput.discountReason,
        ...(discountInput.discountNote && { note: discountInput.discountNote }),
        appliedBy: performedById,
        appliedAt: new Date().toISOString(),
      };
    }

    // totalBill: post-discount snapshot of metadata.totalPrice.
    // gazebos pricing is fixed-at-booking, not pay-as-you-go like PS Park.
    const completedTotalBill = discountData
      ? Number(discountData.finalAmount)
      : originalTotal;

    // Онлайн-предоплата (YooKassa) уже проведена в леджер вебхуком —
    // в гейте она засчитывается, в кассовый FT при завершении не попадает.
    const onlinePaid = Number(existingMeta.onlinePaidAmount ?? 0);
    // Предоплата, принятая менеджером до завершения (#511). Своя кассовая
    // строка в леджере у неё уже есть, поэтому в гейте засчитывается, а в
    // кассовый FT завершения не попадает — иначе выручка задвоится.
    const prepaid = getPrepaidAmount(existingMeta);

    // PAYMENT_REQUIRED gate — see ADR 2026-05-04-gazebos-payment-required-on-complete.
    // CRON not used in gazebos today, but the actorRole branch keeps the door
    // closed to a future cron auto-completion regression.
    if (actorRole !== "CRON") {
      const paidByOperator = (cashAmount ?? 0) + (cardAmount ?? 0);
      // В копейках: иначе 100.1 + 200.2 «не дотягивает» до счёта 300.3.
      const shortfall =
        Math.round((completedTotalBill - onlinePaid - prepaid - paidByOperator) * 100) / 100;
      if (completedTotalBill > 0 && shortfall > 0) {
        throw new BookingError(
          "PAYMENT_REQUIRED",
          `Необходимо принять оплату: не хватает ${shortfall.toLocaleString("ru-RU")} ₽`,
          { shortfall, totalBill: completedTotalBill, paid: paidByOperator, onlinePaid, prepaid }
        );
      }
      // Лишнее на месте — почти всегда полный счёт, принятый поверх уже
      // засчитанной предоплаты: в кассу легли бы деньги, которых там нет.
      // Нулевой приём не блокируем никогда: если онлайн заплачено больше
      // (перенос на более дешёвое время), это разбирают возвратом, а бронь
      // завершить всё равно нужно.
      if (paidByOperator > 0 && shortfall < 0) {
        const due = Math.max(0, Math.round((completedTotalBill - onlinePaid - prepaid) * 100) / 100);
        throw new BookingError(
          "PAYMENT_EXCEEDS_BILL",
          `Сумма больше остатка к оплате: осталось принять ${due.toLocaleString("ru-RU")} ₽, указано ${paidByOperator.toLocaleString("ru-RU")} ₽`,
          { due, totalBill: completedTotalBill, paid: paidByOperator, onlinePaid, prepaid }
        );
      }
    }

    const resolvedCard = cardAmount ?? 0;
    const resolvedCash =
      cashAmount ?? Math.max(0, completedTotalBill - onlinePaid - prepaid - resolvedCard);

    const managerUser = managerId
      ? await prisma.user.findUnique({
          where: { id: managerId },
          select: { name: true, email: true },
        })
      : null;
    const managerName = managerUser?.name ?? managerUser?.email ?? "Менеджер";

    const updatedMetadata = {
      ...existingMeta,
      ...(discountData && {
        discount: discountData,
        totalPrice: discountData.finalAmount,
      }),
    };

    updated = await prisma.$transaction(async (tx) => {
      // Idempotent COMPLETE — same race-guard pattern as PS Park (F1).
      const res = await tx.booking.updateMany({
        where: { id, status: { in: ["CONFIRMED", "CHECKED_IN"] }, updatedAt: booking.updatedAt },
        data: {
          status,
          ...(managerId && { managerId }),
          metadata: updatedMetadata as unknown as import("@prisma/client").Prisma.InputJsonValue,
          cashAmount: resolvedCash,
          cardAmount: resolvedCard,
        },
      });
      const b = await tx.booking.findUniqueOrThrow({ where: { id } });
      if (res.count === 0) {
        // Статус прежний — значит, изменилось другое (например, пришла
        // онлайн-оплата): счёт надо пересчитать, а не считать бронь закрытой.
        throw b.status === booking.status
          ? new BookingError(BOOKING_CHANGED, BOOKING_CHANGED_MESSAGE)
          : new BookingError("ALREADY_COMPLETED", "Бронирование уже завершено");
      }

      // Financial ledger — immutable revenue record. Онлайн-часть уже проведена
      // отдельной ONLINE_PAYMENT-строкой из вебхука; здесь фиксируется только
      // принятое на месте (иначе выручка задвоится). Полностью предоплаченная
      // бронь кассовой записи не создаёт; для броней без онлайн-оплаты
      // сохраняется прежнее поведение (запись пишется даже при нулевом счёте).
      const onSiteTotal = resolvedCash + resolvedCard;
      if (onSiteTotal > 0 || onlinePaid === 0) {
        await tx.financialTransaction.create({
          data: {
            moduleSlug: MODULE_SLUG,
            type: "SESSION_PAYMENT",
            bookingId: id,
            totalAmount: onSiteTotal,
            cashAmount: resolvedCash,
            cardAmount: resolvedCard,
            performedById,
            performedByName: managerName,
            description: `Беседка: ${resource?.name ?? "—"} · ${booking.clientName ?? "—"}`,
            metadata: {
              resourceName: resource?.name ?? "—",
              clientName: booking.clientName ?? "—",
              date: booking.date.toISOString().split("T")[0],
              startTime: booking.startTime.toISOString(),
              endTime: booking.endTime.toISOString(),
              originalTotal,
              ...(onlinePaid > 0 && { onlinePaidAmount: onlinePaid }),
              ...(prepaid > 0 && { prepaidAmount: prepaid }),
              ...(discountData && {
                discountPercent: discountData.percent,
                discountAmount: Number(discountData.amount),
                finalAmount: Number(discountData.finalAmount),
              }),
            } as unknown as import("@prisma/client").Prisma.InputJsonValue,
          },
        });
      }

      const completionAction =
        actorRole === "CRON" ? "booking.auto_complete" : "booking.complete";
      await tx.auditLog.create({
        data: {
          userId: performedById,
          action: completionAction,
          entity: "Booking",
          entityId: id,
          metadata: {
            bookingId: id,
            moduleSlug: MODULE_SLUG,
            resourceName: resource?.name ?? "—",
            clientName: booking.clientName ?? "—",
            totalAmount: completedTotalBill,
            cashAmount: resolvedCash,
            cardAmount: resolvedCard,
            ...(actorRole === "CRON" && { actor: "CRON" }),
          },
        },
      });

      if (discountData) {
        await tx.auditLog.create({
          data: {
            userId: performedById,
            action: "booking.discount_applied",
            entity: "Booking",
            entityId: id,
            metadata: {
              managerId: performedById,
              managerName,
              bookingId: id,
              moduleSlug: MODULE_SLUG,
              resourceName: resource?.name ?? "--",
              clientName: booking.clientName ?? "--",
              originalAmount: Number(discountData.originalAmount),
              discountPercent: discountData.percent,
              discountAmount: Number(discountData.amount),
              finalAmount: Number(discountData.finalAmount),
              discountReason: discountData.reason,
              ...(discountData.note && { discountNote: discountData.note }),
              appliedAt: discountData.appliedAt,
            },
          },
        });
      }

      return b;
    });
  } else {
    updated = await writeBookingSnapshot(prisma, booking, {
      status,
      ...(managerId && { managerId }),
      ...(cancelReason && { cancelReason }),
    });
  }

  const dateStr = booking.date.toISOString().split("T")[0];
  const startStr = formatTime(booking.startTime);
  const endStr = formatTime(booking.endTime);

  const notificationType =
    status === "CONFIRMED"
      ? "booking.confirmed"
      : status === "CANCELLED"
      ? "booking.cancelled"
      : "booking.completed";

  enqueueNotification({
    type: notificationType,
    moduleSlug: MODULE_SLUG,
    entityId: id,
    // Guest bookings have no user to notify — the channel is a manager-initiated callback.
    userId: booking.userId ?? undefined,
    actor: "admin",
    // Неоплаченную бронь с сайта персонал не видел — её отмена ему не новость.
    ...(status === "CANCELLED" && isHiddenFromStaff(booking.metadata) && { staffAudience: "none" as const }),
    data: { resourceName: resource?.name || "", date: dateStr, startTime: startStr, endTime: endStr },
  });

  // Отмена парком/менеджером → полный автовозврат онлайн-предоплаты
  // (политика владельца: отмена парком — возврат всегда). Ошибка возврата
  // не блокирует отмену — логируется внутри для ручного разбора.
  if (status === "CANCELLED") {
    await autoRefundOnCancellation({
      subjectType: "BOOKING",
      subjectId: id,
      trigger: "park_cancellation",
    });
  }

  return updated;
}

/**
 * Отмена брони клиентом.
 *
 * `userId` — владелец брони, от чьего имени идёт отмена. `null` — гостевая
 * бронь: она никому не принадлежит, и отменить её может только тот, кто
 * пришёл по токену из письма (авторизация — на уровне роута /api/booking/
 * [token], который сверяет токен именно с этой строкой). Проверка ниже одна и
 * та же для обоих случаев: актор должен совпасть с владельцем брони.
 */
export async function cancelBooking(
  id: string,
  userId: string | null,
  cancelReason?: string,
  confirmPenalty = false,
  policy: CancellationPolicy = DEFAULT_CANCELLATION_POLICY
): Promise<{ penaltyRequired: true; penaltyAmount: number; basePrice: number } | { penaltyRequired: false; booking: ReturnType<typeof prisma.booking.update> extends Promise<infer T> ? T : never }> {
  const booking = await prisma.booking.findFirst({
    where: { id, moduleSlug: MODULE_SLUG, deletedAt: null },
  });

  if (!booking) {
    throw new BookingError("BOOKING_NOT_FOUND", "Бронирование не найдено");
  }

  if (booking.userId !== userId) {
    throw new BookingError("FORBIDDEN", "Вы не можете отменить чужое бронирование");
  }

  // Клиент отменяет только предстоящую бронь. Заезд и неявку закрывает парк:
  // отмена после них стёрла бы отметку о визите и приписала бы штраф.
  if (booking.status !== "PENDING" && booking.status !== "CONFIRMED") {
    throw new BookingError(
      "INVALID_STATUS_TRANSITION",
      "Эту бронь уже нельзя отменить самостоятельно — свяжитесь с нами"
    );
  }

  const metadata = booking.metadata as BookingMetadata | null;

  // Предоплаченная онлайн бронь живёт по своей политике (решение владельца):
  // >24 ч до начала — бесплатная отмена с полным автовозвратом; ≤24 ч —
  // «штраф» = вся предоплата (возврата нет). Штраф считается от онлайн-суммы.
  const onlinePaid = Number(metadata?.onlinePaidAmount ?? 0);
  const isPrepaid = onlinePaid > 0;
  const basePrice = isPrepaid ? onlinePaid : Number(metadata?.basePrice ?? 0);
  const effectivePolicy = isPrepaid ? PREPAID_CANCELLATION_POLICY : policy;

  const cancellationResult = computeCancellationPenalty(
    booking.startTime,
    new Date(),
    basePrice,
    effectivePolicy,
    false
  );

  if (cancellationResult.penaltyApplied && !confirmPenalty) {
    return {
      penaltyRequired: true,
      penaltyAmount: cancellationResult.penaltyAmount,
      basePrice: cancellationResult.basePrice,
    };
  }

  const resource = await prisma.resource.findUnique({
    where: { id: booking.resourceId },
    select: { name: true },
  });

  // Return inventory if booking was CONFIRMED and had items
  const wasConfirmed = booking.status === "CONFIRMED";
  const metadataForItems = booking.metadata as BookingMetadata | null;
  const items = (metadataForItems?.items ?? []) as BookingItemSnapshot[];

  const penaltyMetadata =
    cancellationResult.penaltyApplied
      ? {
          cancelPenalty: {
            amount: cancellationResult.penaltyAmount.toFixed(2),
            reason: "late_cancellation",
            appliedAt: new Date().toISOString(),
          },
        }
      : {};

  const updatedMetadata = { ...metadataForItems, ...penaltyMetadata } as import("@prisma/client").Prisma.InputJsonValue;

  let updated;
  if (wasConfirmed && items.length > 0) {
    updated = await prisma.$transaction(async (tx) => {
      const b = await writeBookingSnapshot(tx, booking, {
        status: "CANCELLED",
        ...(cancelReason && { cancelReason }),
        metadata: updatedMetadata,
      });
      await returnBookingItems(tx, id, MODULE_SLUG, items, userId ?? "system");
      return b;
    });
  } else {
    updated = await writeBookingSnapshot(prisma, booking, {
      status: "CANCELLED",
      ...(cancelReason && { cancelReason }),
      metadata: updatedMetadata,
    });
  }

  const dateStr = booking.date.toISOString().split("T")[0];
  const startStr = formatTime(booking.startTime);
  const endStr = formatTime(booking.endTime);

  enqueueNotification({
    type: "booking.cancelled",
    moduleSlug: MODULE_SLUG,
    entityId: id,
    userId: userId ?? undefined,
    actor: "client",
    // Неоплаченную бронь с сайта персонал не видел — её отмена ему не новость.
    ...(isHiddenFromStaff(booking.metadata) && { staffAudience: "none" as const }),
    data: { resourceName: resource?.name || "", date: dateStr, startTime: startStr, endTime: endStr },
  });

  // Автовозврат предоплаты по политике: >24 ч до начала — полный возврат,
  // ≤24 ч — возврата нет (внутри сервиса тот же порог). Ошибка возврата
  // не блокирует отмену.
  if (isPrepaid) {
    await autoRefundOnCancellation({
      subjectType: "BOOKING",
      subjectId: id,
      trigger: "client_cancellation",
      eventStartTime: booking.startTime,
    });
  }

  return { penaltyRequired: false, booking: updated };
}

// === САМОСТОЯТЕЛЬНЫЙ ПЕРЕНОС БРОНИ КЛИЕНТОМ (п. 7.7 оферты) ===

/**
 * Перенос брони клиентом со страницы управления.
 *
 * Авторизация — на уровне роута по токену из письма; сюда бронь приходит уже
 * найденной. Проверки права переноса (запас по времени, окно 90 дней,
 * неизрасходованное право) живут в booking/manage.ts и переиспользуются
 * страницей, чтобы показанное клиенту и разрешённое сервером не разъезжались.
 *
 * Цена пересчитывается по действующему прайсу: разница доплачивается или
 * возвращается по п. 7.7 оферты. Автоматически деньги здесь не двигаются —
 * доплату и возврат проводит менеджер, поэтому дельта пишется в metadata и
 * уходит в уведомление.
 */
export async function rescheduleBookingByClient(
  bookingId: string,
  input: { date: string; startTime: string; endTime: string }
) {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, moduleSlug: MODULE_SLUG, deletedAt: null },
  });
  if (!booking) throw new BookingError("BOOKING_NOT_FOUND", "Бронирование не найдено");

  const eligibility = checkRescheduleEligibility(booking);
  if (!eligibility.allowed) {
    throw new BookingError("RESCHEDULE_NOT_ALLOWED", eligibility.reason);
  }

  const newDate = new Date(input.date);
  const start = parseDatetime(input.date, input.startTime);
  const end = parseDatetime(input.date, input.endTime);

  if (start >= end) {
    throw new BookingError("INVALID_TIME_RANGE", "Время начала должно быть раньше окончания");
  }
  if (newDate > eligibility.windowEndsAt) {
    throw new BookingError(
      "RESCHEDULE_WINDOW_EXCEEDED",
      `Перенести можно на дату в пределах ${RESCHEDULE_WINDOW_DAYS} дней с даты бронирования`
    );
  }
  if (start <= new Date()) {
    throw new BookingError("DATE_IN_PAST", "Нельзя перенести на прошедшее время");
  }

  // Самоперенос по токену — тоже в пределах смены. Без этой проверки страница
  // /booking/[token] осталась бы единственным входом, через который бронь
  // уезжает за часы работы.
  const { openHour, closeHour } = await getOpenCloseHours();
  const { fullDay } = assertWithinWorkingHours(
    input.startTime,
    input.endTime,
    openHour,
    closeHour
  );

  const durationHours = (end.getTime() - start.getTime()) / 3_600_000;
  const minHours = await getMinBookingHours();
  if (durationHours < minHours) {
    throw new BookingError(
      "DURATION_BELOW_MIN",
      `Минимальное бронирование — ${minHours} ${pluralHours(minHours)}`
    );
  }

  const resource = await prisma.resource.findFirst({
    where: { id: booking.resourceId, moduleSlug: MODULE_SLUG, isActive: true },
  });
  if (!resource) throw new BookingError("RESOURCE_NOT_FOUND", "Беседка недоступна");

  const metadata = (booking.metadata as BookingMetadata | null) ?? {};
  const itemsTotal = Number(metadata.itemsTotal ?? 0);
  const pricing = computeGazeboPricing(
    start,
    end,
    input.date,
    resource.metadata,
    resource.pricePerHour ? Number(resource.pricePerHour) : null,
    itemsTotal
  );
  const priceDelta = Number(pricing.totalPrice) - Number(metadata.totalPrice ?? 0);

  const rescheduledFrom = {
    date: booking.date.toISOString().split("T")[0],
    startTime: formatTime(booking.startTime),
    endTime: formatTime(booking.endTime),
  };

  const bufferMinutes = await getCleaningBufferMinutes(MODULE_SLUG);
  const updated = await prisma
    .$transaction(async (tx) => {
      await lockSlot(tx, MODULE_SLUG, booking.resourceId, newDate);

      const conflict = await tx.booking.findFirst({
        where: {
          moduleSlug: MODULE_SLUG,
          deletedAt: null,
          resourceId: booking.resourceId,
          id: { not: booking.id },
          status: { in: ACTIVE_BOOKING_STATUSES },
          date: newDate,
          // Перенос клиентом: буфер на уборку действует (#1067).
          OR: [bufferedOverlapWhere(start, end, bufferMinutes)],
        },
      });
      if (conflict) throw new BookingError("BOOKING_CONFLICT", "Это время уже занято");

      return writeBookingSnapshot(tx, booking, {
        date: newDate,
        startTime: start,
        endTime: end,
        metadata: {
          ...markRescheduleUsed(metadata),
          rescheduledFrom,
          basePrice: pricing.basePrice,
          pricePerHour: pricing.pricePerHour,
          totalPrice: pricing.totalPrice,
          appliedDayRate: pricing.appliedDayRate,
          fullDay,
          ...(priceDelta !== 0 && { reschedulePriceDelta: priceDelta.toFixed(2) }),
        } as unknown as Prisma.InputJsonValue,
      });
    })
    .catch(async (err) => {
      if (await handleOverlapBackstop(err, MODULE_SLUG, booking.resourceId)) {
        throw new BookingError("BOOKING_CONFLICT", "Это время уже занято");
      }
      throw err;
    });

  enqueueNotification({
    type: "booking.rescheduled",
    moduleSlug: MODULE_SLUG,
    entityId: booking.id,
    userId: booking.userId ?? undefined,
    actor: "client",
    data: {
      resourceName: resource.name,
      date: input.date,
      startTime: input.startTime,
      endTime: input.endTime,
      oldDate: rescheduledFrom.date,
      oldStartTime: rescheduledFrom.startTime,
      oldEndTime: rescheduledFrom.endTime,
      clientName: booking.clientName ?? "",
      ...(priceDelta !== 0 && { priceDelta }),
    },
  });

  return { booking: updated, priceDelta };
}

// === CHECK-IN ===

export async function checkInBooking(bookingId: string, managerId: string) {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, moduleSlug: MODULE_SLUG, deletedAt: null },
  });
  if (!booking) throw new BookingError("BOOKING_NOT_FOUND", "Бронирование не найдено");

  const now = new Date();

  try {
    assertValidTransition({
      currentStatus: booking.status,
      targetStatus: "CHECKED_IN",
      actorRole: "MANAGER",
      now,
      startTime: booking.startTime,
      noShowThresholdMinutes: await getNoShowThresholdMinutes(),
    });
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    throw new BookingError(e.code ?? "INVALID_STATUS_TRANSITION", e.message ?? "Недопустимый переход");
  }

  const checkinData = buildCheckInMetadata(managerId, now);
  const existingMetadata = (booking.metadata as BookingMetadata | null) ?? {};

  const isFromNoShow = booking.status === "NO_SHOW";
  const newMetadata = (isFromNoShow
    ? { ...existingMetadata, lateCheckedInAt: checkinData.checkedInAt, checkedInBy: managerId }
    : { ...existingMetadata, ...checkinData }) as import("@prisma/client").Prisma.InputJsonValue;

  if (!isFromNoShow) {
    return writeBookingSnapshot(prisma, booking, {
      status: "CHECKED_IN",
      managerId,
      metadata: newMetadata,
    });
  }

  // Опоздавший гость (NO_SHOW → CHECKED_IN): слот честно освободился, когда
  // бронь ушла в NO_SHOW, и мог быть отдан другому гостю (#424, #429). Тот же
  // конфликт-чек под блокировкой слота, что и при создании брони (#478).
  return prisma.$transaction(async (tx) => {
    await lockSlot(tx, MODULE_SLUG, booking.resourceId, booking.date);

    const conflict = await tx.booking.findFirst({
      where: {
        moduleSlug: MODULE_SLUG,
        deletedAt: null,
        resourceId: booking.resourceId,
        id: { not: bookingId },
        status: { in: ACTIVE_BOOKING_STATUSES },
        date: booking.date,
        startTime: { lt: booking.endTime },
        endTime: { gt: booking.startTime },
      },
    });

    if (conflict) {
      throw new BookingError("BOOKING_CONFLICT", "Слот уже занят другой бронью — реактивировать неявку нельзя");
    }

    return writeBookingSnapshot(tx, booking, {
      status: "CHECKED_IN",
      managerId,
      metadata: newMetadata,
    });
  }).catch(async (err) => {
    if (await handleOverlapBackstop(err, MODULE_SLUG, booking.resourceId)) {
      throw new BookingError("BOOKING_CONFLICT", "Слот уже занят другой бронью — реактивировать неявку нельзя");
    }
    throw err;
  });
}

// === MARK NO-SHOW ===

export async function markNoShow(
  bookingId: string,
  actorId: string,
  reason: "manual" | "auto" = "manual"
) {
  const booking = await prisma.booking.findFirst({
    where: { id: bookingId, moduleSlug: MODULE_SLUG, deletedAt: null },
  });
  if (!booking) throw new BookingError("BOOKING_NOT_FOUND", "Бронирование не найдено");

  const now = new Date();
  const actorRole = reason === "auto" ? "CRON" : "MANAGER";

  try {
    assertValidTransition({
      currentStatus: booking.status,
      targetStatus: "NO_SHOW",
      actorRole,
      now,
      startTime: booking.startTime,
      noShowThresholdMinutes: await getNoShowThresholdMinutes(),
    });
  } catch (err: unknown) {
    const e = err as { code?: string; message?: string };
    throw new BookingError(e.code ?? "INVALID_STATUS_TRANSITION", e.message ?? "Недопустимый переход");
  }

  const noShowData = buildNoShowMetadata(reason, now, actorId);
  const existingMetadata = (booking.metadata as BookingMetadata | null) ?? {};

  return writeBookingSnapshot(prisma, booking, {
    status: "NO_SHOW",
    metadata: { ...existingMetadata, ...noShowData } as Prisma.InputJsonValue,
  });
}

// === AVAILABILITY ===

export async function getAvailability(
  date: string,
  resourceId?: string
): Promise<import("./types").AvailabilityResponse> {
  const [minBookingHours, { openHour, closeHour }, bufferMinutes, resources] = await Promise.all([
    getMinBookingHours(),
    getOpenCloseHours(),
    getCleaningBufferMinutes(MODULE_SLUG),
    resourceId
      ? prisma.resource.findMany({
          where: { id: resourceId, moduleSlug: MODULE_SLUG, isActive: true },
        })
      : prisma.resource.findMany({
          where: { moduleSlug: MODULE_SLUG, isActive: true },
          orderBy: { name: "asc" },
        }),
  ]);

  const bookingDate = new Date(date);
  const now = new Date();

  const existingBookings = await prisma.booking.findMany({
    where: {
      moduleSlug: MODULE_SLUG,
      deletedAt: null,
      date: bookingDate,
      status: { in: ACTIVE_BOOKING_STATUSES },
      ...(resourceId && { resourceId }),
    },
  });

  const resourcesData: DayAvailability[] = resources.map((resource) => {
    const resourceBookings = existingBookings.filter(
      (b) => b.resourceId === resource.id
    );

    const slots: TimeSlot[] = [];
    for (let hour = openHour; hour < closeHour; hour += SLOT_DURATION_HOURS) {
      const slotStart = `${hour.toString().padStart(2, "0")}:00`;
      const slotEnd = `${(hour + SLOT_DURATION_HOURS).toString().padStart(2, "0")}:00`;
      const slotStartDt = parseDatetime(date, slotStart);
      const slotEndDt = parseDatetime(date, slotEnd);

      // Буфер на уборку не показываем отдельно, слот просто недоступен (#1067).
      const isBooked = resourceBookings.some((b) =>
        isSlotBlocked(b, slotStartDt, slotEndDt, bufferMinutes)
      );

      slots.push({
        startTime: slotStart,
        endTime: slotEnd,
        // Начавшийся слот createBooking уже не примет — не предлагаем его.
        isAvailable: !isBooked && slotStartDt > now,
      });
    }

    const pricing = getResourcePricing(
      resource.metadata,
      resource.pricePerHour ? Number(resource.pricePerHour) : null,
      date
    );

    return { date, resource, slots, pricing };
  });

  return { resources: resourcesData, minBookingHours, openHour, closeHour };
}

// === TIMELINE ===

export async function getTimeline(date: string): Promise<TimelineData> {
  const resources = await prisma.resource.findMany({
    where: { moduleSlug: MODULE_SLUG, isActive: true },
    orderBy: { name: "asc" },
  });

  const bookingDate = new Date(date);
  const bookings = await prisma.booking.findMany({
    where: {
      moduleSlug: MODULE_SLUG,
      deletedAt: null,
      date: bookingDate,
      status: { in: ACTIVE_BOOKING_STATUSES },
    },
    select: {
      id: true,
      resourceId: true,
      startTime: true,
      endTime: true,
      status: true,
      clientName: true,
      clientPhone: true,
      user: { select: { name: true, phone: true } },
      metadata: true,
      cashAmount: true,
      cardAmount: true,
    },
    orderBy: { startTime: "asc" },
  });

  const [{ openHour, closeHour }, minBookingHours, cleaningBufferMinutes] = await Promise.all([
    getOpenCloseHours(),
    getMinBookingHours(),
    getCleaningBufferMinutes(MODULE_SLUG),
  ]);
  const hours = Array.from({ length: closeHour - openHour }, (_, i) =>
    `${(openHour + i).toString().padStart(2, "0")}:00`
  );

  return {
    date,
    resources,
    bookings: bookings.map((b) => ({
      id: b.id,
      resourceId: b.resourceId,
      startTime: b.startTime.toISOString(),
      endTime: b.endTime.toISOString(),
      status: b.status as "PENDING" | "CONFIRMED" | "CHECKED_IN",
      // Бронь из личного кабинета и бота хранит гостя в учётной записи.
      clientName: b.clientName ?? b.user?.name ?? null,
      clientPhone: b.clientPhone ?? b.user?.phone ?? null,
      metadata: b.metadata as Record<string, unknown> | null,
      cashAmount: b.cashAmount?.toString() ?? null,
      cardAmount: b.cardAmount?.toString() ?? null,
    })),
    hours,
    minBookingHours,
    cleaningBufferMinutes,
  };
}

// === ANALYTICS ===

export async function getAnalytics(period: "week" | "month" | "quarter"): Promise<ModuleAnalytics> {
  const { from: dateFrom, to: dateTo, fromInstant, days } = getAnalyticsRange(period);

  // Fetch resources first for name lookup and occupancy calculation
  const resources = await prisma.resource.findMany({
    where: { moduleSlug: MODULE_SLUG, isActive: true },
  });
  const resourceMap = new Map(resources.map((r) => [r.id, r]));

  const bookings = await prisma.booking.findMany({
    where: {
      moduleSlug: MODULE_SLUG,
      deletedAt: null,
      // Без верхней границы в «прошлую неделю» попадали будущие брони.
      date: { gte: dateFrom, lte: dateTo },
    },
  });

  // Фактически поступившие деньги за период — сумма финансовых проводок модуля
  // (онлайн-оплаты ЮKassa + касса; возвраты хранятся отрицательными и вычитаются
  // сами). Не зависит от статуса брони — поэтому оплаченные, но ещё не
  // «завершённые» брони тоже видны в кассе.
  const receivedAgg = await prisma.financialTransaction.aggregate({
    where: { moduleSlug: MODULE_SLUG, createdAt: { gte: fromInstant } },
    _sum: { totalAmount: true },
  });
  const totalReceived = Number(receivedAgg._sum.totalAmount ?? 0);

  const completed = bookings.filter((b) => b.status === "COMPLETED");
  const cancelled = bookings.filter((b) => b.status === "CANCELLED");

  const { openHour, closeHour } = await getOpenCloseHours();
  // Загрузка = занятые часы ÷ рабочие часы. Число броней вместо часов
  // занижало её кратно средней длительности брони.
  const totalHours = resources.length * (closeHour - openHour) * days;
  const bookedHours = bookings
    .filter((b) => resourceMap.has(b.resourceId) && ["CONFIRMED", "COMPLETED", "CHECKED_IN"].includes(b.status))
    .reduce((sum, b) => sum + (b.endTime.getTime() - b.startTime.getTime()) / 3_600_000, 0);
  const occupancyRate = totalHours > 0 ? Math.round((bookedHours / totalHours) * 100) / 100 : 0;

  // Use the same price snapshot for the total, day and gazebo breakdowns.
  let totalKopeks = 0;
  const byDayMap = new Map<string, { bookings: number; kopeks: number }>();
  const byResourceMap = new Map<string, { resourceName: string; bookings: number; kopeks: number }>();
  for (const booking of bookings) {
    const day = booking.date.toISOString().split("T")[0];
    const resource = resourceMap.get(booking.resourceId);
    const dayEntry = byDayMap.get(day) ?? { bookings: 0, kopeks: 0 };
    const resourceEntry = byResourceMap.get(booking.resourceId) ?? {
      resourceName: resource?.name ?? "—", bookings: 0, kopeks: 0,
    };
    dayEntry.bookings++;
    resourceEntry.bookings++;
    if (booking.status === "COMPLETED") {
      const { kopeks } = gazeboBookingRevenue(booking, resource?.pricePerHour == null ? null : Number(resource.pricePerHour));
      totalKopeks += kopeks;
      dayEntry.kopeks += kopeks;
      resourceEntry.kopeks += kopeks;
    }
    byDayMap.set(day, dayEntry);
    byResourceMap.set(booking.resourceId, resourceEntry);
  }
  const totalRevenue = totalKopeks / 100;
  const averageCheck = completed.length ? Math.round(totalRevenue / completed.length) : 0;
  const byDay = Array.from(byDayMap, ([date, entry]) => ({
    date, bookings: entry.bookings, revenue: entry.kopeks / 100,
  })).sort((a, b) => a.date.localeCompare(b.date));
  const byResource = Array.from(byResourceMap, ([resourceId, entry]) => ({
    resourceId, resourceName: entry.resourceName, bookings: entry.bookings, revenue: entry.kopeks / 100,
  })).sort((a, b) => b.bookings - a.bookings);

  // Top hours
  const hourCounts = new Map<number, number>();
  for (const b of bookings) {
    // Московский час, а не серверный (getHours на UTC-сервере давал бы сдвиг).
    const hour = getMoscowHour(b.startTime);
    hourCounts.set(hour, (hourCounts.get(hour) ?? 0) + 1);
  }
  const topHours = Array.from(hourCounts.entries())
    .map(([hour, bookings]) => ({ hour, bookings }))
    .sort((a, b) => b.bookings - a.bookings);

  return {
    totalBookings: bookings.length,
    completedBookings: completed.length,
    cancelledBookings: cancelled.length,
    totalRevenue,
    totalReceived,
    averageCheck,
    occupancyRate,
    byDay,
    byResource,
    topHours,
  };
}

// === PAGINATED BOOKINGS ===

export async function listBookingsPaginated(params: {
  page?: number;
  perPage?: number;
  status?: string;
  resourceId?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  userId?: string;
}) {
  const page = params.page ?? 1;
  const perPage = params.perPage ?? 20;
  const skip = (page - 1) * perPage;

  const where: Record<string, unknown> = { moduleSlug: MODULE_SLUG, deletedAt: null };
  if (params.status) where.status = params.status;
  if (params.resourceId) where.resourceId = params.resourceId;
  if (params.userId) where.userId = params.userId;
  if (params.dateFrom || params.dateTo) {
    const dateFilter: Record<string, Date> = {};
    if (params.dateFrom) dateFilter.gte = new Date(params.dateFrom);
    if (params.dateTo) dateFilter.lte = new Date(params.dateTo);
    where.date = dateFilter;
  }
  // #438: «гость звонит: я бронировал» — найти по имени/телефону, не листая дни.
  if (params.search) {
    where.OR = [
      { clientName: { contains: params.search, mode: "insensitive" } },
      { clientPhone: { contains: params.search, mode: "insensitive" } },
      { user: { name: { contains: params.search, mode: "insensitive" } } },
      { user: { phone: { contains: params.search, mode: "insensitive" } } },
    ];
  }

  const [rawBookings, total, resources] = await Promise.all([
    prisma.booking.findMany({
      where,
      include: {
        user: { select: { name: true, phone: true, email: true } },
      },
      orderBy: { date: "desc" },
      skip,
      take: perPage,
    }),
    prisma.booking.count({ where }),
    prisma.resource.findMany({ where: { moduleSlug: MODULE_SLUG } }),
  ]);

  const resourceMap = new Map(resources.map((r) => [r.id, r]));
  const bookings = rawBookings.map((b) => ({
    ...b,
    resource: resourceMap.get(b.resourceId) ?? null,
  }));

  return { bookings, total, page, perPage };
}

// === DELETION ===

/**
 * Мягкое удаление: бронь исчезает из списков, сетки и доступности. Товары
 * подтверждённой брони уже списаны со склада — возвращаем их вместе с ней.
 */
export async function softDeleteBooking(id: string, performedById: string) {
  const booking = await prisma.booking.findFirst({
    where: { id, moduleSlug: MODULE_SLUG, deletedAt: null },
  });
  if (!booking) throw new BookingError("BOOKING_NOT_FOUND", "Бронирование не найдено");

  const items = ((booking.metadata as BookingMetadata | null)?.items ?? []) as BookingItemSnapshot[];

  return prisma.$transaction(async (tx) => {
    const deleted = await writeBookingSnapshot(tx, booking, { deletedAt: new Date() });
    if (booking.status === "CONFIRMED" && items.length > 0) {
      await returnBookingItems(tx, id, MODULE_SLUG, items, performedById);
    }
    return deleted;
  });
}

// === HELPERS ===

function parseDatetime(date: string, time: string): Date {
  // Трактуем ввод как Moscow-время → UTC-инстант. Без явного смещения
  // `new Date("...T16:00:00")` парсился бы в TZ сервера (UTC), из-за чего
  // бронь «на 16:00» сохранялась со сдвигом +3ч.
  return parseMoscowDateTime(date, time);
}

export class BookingError extends Error {
  code: string;
  metadata?: Record<string, unknown>;
  constructor(code: string, message: string, metadata?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.name = "BookingError";
    if (metadata) this.metadata = metadata;
  }
}
