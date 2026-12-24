import type { Booking, Prisma } from "@prisma/client";

/**
 * Защита от потерянной записи поверх изменившейся брони.
 *
 * Переход статуса — это «прочитал бронь → проверил правила → записал». Между
 * чтением и записью успевает второй администратор, крон или вебхук оплаты, и
 * безусловная запись молча затирает чужое изменение: деньги из
 * `metadata.onlinePaidAmount` пропадают, товар списывается дважды.
 *
 * Поэтому пишем только в ту строку, которую читали: `status` и `updatedAt`
 * обязаны совпасть. Иначе запись не проходит, и вызывающий код отвечает 409
 * «обновите страницу» — повторное действие увидит уже свежую бронь.
 */
export function unchangedBookingWhere(
  booking: Pick<Booking, "id" | "status" | "updatedAt">
) {
  return { id: booking.id, status: booking.status, updatedAt: booking.updatedAt };
}

/** Код ответа «бронь изменилась, пока вы на неё смотрели» — один на оба модуля. */
export const BOOKING_CHANGED = "BOOKING_CHANGED";
export const BOOKING_CHANGED_MESSAGE = "Бронь уже изменена. Обновите страницу";

/**
 * Обновляет бронь, если она не изменилась с момента чтения. `null` — изменилась.
 *
 * `updatedAt` сменяется при каждой записи, поэтому из двух одновременных
 * запросов строку обновит ровно один: второй дождётся блокировки строки и уже
 * не найдёт прежнего значения.
 */
export async function updateUnchangedBooking(
  db: Pick<Prisma.TransactionClient, "booking">,
  booking: Pick<Booking, "id" | "status" | "updatedAt">,
  data: Prisma.BookingUncheckedUpdateInput
): Promise<Booking | null> {
  try {
    return await db.booking.update({ where: unchangedBookingWhere(booking), data });
  } catch (error) {
    // P2025 — под условие не попала ни одна строка.
    if ((error as { code?: string }).code === "P2025") return null;
    throw error;
  }
}
