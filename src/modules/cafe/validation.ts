import { z } from "zod";

/** Внешний URL или наш served-путь загруженного фото позиции. */
const imageUrlSchema = z.union([
  z.string().url(),
  z.string().regex(/^\/api\/cafe\/menu\/images\/[\w.-]+$/, "Некорректный путь изображения"),
]);

/** Копейки — минимум: иначе сумма позиций чека разойдётся с суммой платежа. */
const priceSchema = z
  .number()
  .positive("Цена должна быть положительной")
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Цена — не точнее копейки");

export const createMenuItemSchema = z.object({
  category: z.string().min(1, "Категория обязательна").max(100),
  name: z.string().min(1, "Название обязательно").max(200),
  description: z.string().max(500).optional(),
  price: priceSchema,
  imageUrl: imageUrlSchema.optional(),
  sortOrder: z.number().int().optional(),
});

export const updateMenuItemSchema = createMenuItemSchema.partial().extend({
  isAvailable: z.boolean().optional(),
});

/** Те же пределы держит корзина: форма не даёт собрать заказ, который сервер отвергнет. */
export const ORDER_LIMITS = {
  quantity: 99,
  items: 100,
  deliveryTo: 50,
  comment: 500,
} as const;

export const orderItemSchema = z.object({
  menuItemId: z.string().min(1),
  quantity: z
    .number()
    .int()
    .positive("Количество должно быть положительным")
    .max(ORDER_LIMITS.quantity, `Не больше ${ORDER_LIMITS.quantity} штук одной позиции`),
});

export const createOrderSchema = z.object({
  items: z
    .array(orderItemSchema)
    .min(1, "Заказ должен содержать хотя бы один товар")
    .max(ORDER_LIMITS.items, "Слишком много позиций в одном заказе"),
  deliveryTo: z
    .string()
    .max(ORDER_LIMITS.deliveryTo, `Адрес доставки — не длиннее ${ORDER_LIMITS.deliveryTo} символов`)
    .optional(),
  comment: z
    .string()
    .max(ORDER_LIMITS.comment, `Комментарий — не длиннее ${ORDER_LIMITS.comment} символов`)
    .optional(),
  bookingId: z.string().cuid("bookingId должен быть валидным CUID").optional(),
});

/**
 * Адрес доставки чека 54-ФЗ. Вынесен отдельно, чтобы форма чекаута проверяла
 * ввод той же схемой до отправки: иначе опечатка доезжает до сервера, а тот
 * создаёт заказ и тут же отменяет его (см. createCheckout) — мусор в БД.
 */
export const receiptEmailSchema = z.string().email("Некорректный email").max(200);

/**
 * Публичный QR-чекаут. Контакт для чека 54-ФЗ опционален на уровне схемы:
 * обязательность при включённой фискализации проверяет сервис платежей
 * (PAYMENT_CONTACT_REQUIRED) — единственный источник знания об этом режиме.
 *
 * Только email: фискализация — «Чеки от ЮKassa», а она доставляет чек
 * исключительно на почту (СМС недоступна). Принятый телефон означал бы
 * успешный платёж с недоставленным чеком, то есть нарушение 54-ФЗ.
 */
export const checkoutSchema = createOrderSchema.omit({ bookingId: true }).extend({
  customerEmail: receiptEmailSchema.optional(),
});

const dateRegex = /^\d{4}-\d{2}-\d{2}$/;

export const orderFilterSchema = z.object({
  status: z.enum(["NEW", "PREPARING", "READY", "DELIVERED", "CANCELLED"]).optional(),
  userId: z.string().optional(),
  dateFrom: z.string().regex(dateRegex).optional(),
  dateTo: z.string().regex(dateRegex).optional(),
  paid: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

export const statsQuerySchema = z
  .object({
    dateFrom: z.string().regex(dateRegex, "Формат даты: YYYY-MM-DD"),
    dateTo: z.string().regex(dateRegex, "Формат даты: YYYY-MM-DD"),
  })
  .refine((q) => q.dateFrom <= q.dateTo, {
    message: "dateFrom должна быть не позже dateTo",
  });
