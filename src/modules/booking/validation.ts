import { z } from "zod";
import { DISCOUNT_REASONS } from "./discount";

export const checkoutDiscountSchema = z
  .object({
    discountPercent: z
      .number()
      .int("Процент скидки должен быть целым числом")
      .min(1, "Минимальная скидка — 1%")
      .max(100, "Скидка не может превышать 100%"),
    discountReason: z
      .enum(DISCOUNT_REASONS, {
        error: "Выберите причину из списка",
      }),
    discountNote: z
      .string()
      .min(5, "Минимальная длина пояснения — 5 символов")
      .max(500, "Максимальная длина пояснения — 500 символов")
      .optional(),
  })
  .refine(
    (data) => {
      if (data.discountReason === "other" && (!data.discountNote || data.discountNote.length < 5)) {
        return false;
      }
      return true;
    },
    { message: "При выборе 'Другое' укажите пояснение (минимум 5 символов)", path: ["discountNote"] }
  );

export type CheckoutDiscountInput = z.infer<typeof checkoutDiscountSchema>;

/** Статусы брони (зеркало enum BookingStatus в prisma/schema.prisma). */
export const BOOKING_STATUSES = [
  "PENDING",
  "CONFIRMED",
  "CHECKED_IN",
  "COMPLETED",
  "CANCELLED",
  "NO_SHOW",
] as const;

/**
 * Суммы кассовой разбивки. `min(0)` — главное: до фикса #432 роуты принимали
 * тело ad-hoc `typeof`-проверками, и пара `cashAmount=2000, cardAmount=-1000`
 * при счёте 1000 проходила гейт PAYMENT_REQUIRED (сумма сходится), а в
 * FinancialTransaction уезжала разбивка с отрицательной картой — сверка смены
 * (`getDayReport`/`closeShift`) получалась искажённой.
 *
 * `nullish` вместо `optional`: клиенты присылают отсутствующую сумму и как
 * пропуск ключа, и как `null`; строгий optional превратил бы второй случай
 * в 422 на завершении брони.
 */
const paymentAmountSchema = z
  .number()
  .min(0, "Сумма оплаты не может быть отрицательной")
  .max(10_000_000, "Сумма оплаты слишком велика")
  .nullish()
  .transform((v) => v ?? undefined);

/**
 * Тело PATCH /api/{gazebos,ps-park}/bookings/:id в режиме смены статуса.
 * Общая схема для обоих модулей — разбивка «нал/карта» и переходы статусов
 * у них одинаковые. Поля скидки валидируются отдельно `checkoutDiscountSchema`
 * (только при COMPLETED), поэтому здесь их нет; неизвестные ключи Zod отбросит.
 */
export const updateBookingStatusSchema = z.object({
  status: z.enum(BOOKING_STATUSES, { error: "Недопустимый статус брони" }),
  reason: z
    .string()
    .max(500, "Максимальная длина причины — 500 символов")
    .nullish()
    .transform((v) => v ?? undefined),
  confirmPenalty: z.boolean().nullish(),
  cashAmount: paymentAmountSchema,
  cardAmount: paymentAmountSchema,
  // Абонемент PS Park: пустая строка = «без абонемента», как и отсутствие поля.
  subscriptionId: z
    .string()
    .max(64, "Некорректный ID абонемента")
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : undefined)),
});

export type UpdateBookingStatusInput = z.infer<typeof updateBookingStatusSchema>;

/**
 * Восстановление ошибочно закрытой брони (#511). Пароль обязателен —
 * действие затрагивает деньги и расписание, поэтому строгость та же, что
 * у удаления данных (AC-7).
 */
export const restoreBookingSchema = z.object({
  password: z.string().min(1, "Введите пароль"),
  reason: z
    .string()
    .max(500, "Максимальная длина причины — 500 символов")
    .nullish()
    .transform((v) => (v && v.trim().length > 0 ? v.trim() : undefined)),
});

export type RestoreBookingRequest = z.infer<typeof restoreBookingSchema>;

/**
 * Приём оплаты до завершения брони (#511) — предоплата наличными или картой,
 * которую менеджер берёт при подтверждении по телефону. Хотя бы одна из сумм
 * должна быть положительной, иначе действие бессмысленно.
 */
export const recordPrepaymentSchema = z
  .object({
    cashAmount: z
      .number()
      .min(0, "Сумма оплаты не может быть отрицательной")
      .max(10_000_000, "Сумма оплаты слишком велика")
      .nullish()
      .transform((v) => v ?? 0),
    cardAmount: z
      .number()
      .min(0, "Сумма оплаты не может быть отрицательной")
      .max(10_000_000, "Сумма оплаты слишком велика")
      .nullish()
      .transform((v) => v ?? 0),
  })
  .refine((d) => d.cashAmount > 0 || d.cardAmount > 0, {
    message: "Укажите сумму оплаты",
    path: ["cashAmount"],
  });

export type RecordPrepaymentRequest = z.infer<typeof recordPrepaymentSchema>;

/**
 * Запрос автокомплита гостя по телефону в quick-форме (#666). `phone` —
 * произвольный фрагмент номера (не обязательно нормализованный), минимум
 * 3 символа — короче даёт слишком широкую выдачу по всей истории модуля.
 */
export const guestSearchQuerySchema = z.object({
  phone: z.string().trim().min(3, "Минимум 3 символа для поиска").max(30),
});

export type GuestSearchQuery = z.infer<typeof guestSearchQuerySchema>;

/**
 * Запрос печатного листа дня (#668). `includeCancelled` приходит из
 * query-строки как `"true"`/`"false"` (или отсутствует) — не boolean.
 */
export const printScheduleQuerySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Формат даты: YYYY-MM-DD"),
  includeCancelled: z
    .enum(["true", "false"])
    .nullish()
    .transform((v) => v === "true"),
});

export type PrintScheduleQuery = z.infer<typeof printScheduleQuerySchema>;

/**
 * Недельный вид расписания (US-5, эпик #442): единственный параметр —
 * `weekStart`. Окно жёстко 7 дней, любую дату сервер нормализует к
 * понедельнику; `dateTo`/`days` намеренно отсутствуют — защита от
 * неограниченного диапазонного скана (ADR 2026-08-23, §7.1).
 */
export const weekTimelineQuerySchema = z.object({
  weekStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Формат даты: YYYY-MM-DD"),
});
export type WeekTimelineQuery = z.infer<typeof weekTimelineQuerySchema>;

const slotTimeSchema = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Формат времени: HH:mm");

/** Слот из бота и Mini App: без проверки мусор в дате доходил до базы и давал 500. */
export const slotRequestSchema = z.object({
  resourceId: z.string().min(1, "ID ресурса обязателен").max(100),
  date: z.iso.date("Формат даты: YYYY-MM-DD"),
  startTime: slotTimeSchema,
  endTime: slotTimeSchema,
});
