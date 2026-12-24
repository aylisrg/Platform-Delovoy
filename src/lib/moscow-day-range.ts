import { parseMoscowDateTime } from "@/lib/format";

const DAY_MS = 86_400_000;

/**
 * Фильтр Prisma по моменту времени для дат «с» и «по» (`YYYY-MM-DD`, обе
 * включительно). Сутки московские: контейнер живёт в UTC, и `new Date("…")`
 * относил бы события 00:00–03:00 МСК к предыдущему дню.
 *
 * Не годится для полей-календарных дат, которые хранятся полуночью UTC
 * (`Booking.date`, `StockReceipt.receivedAt`).
 */
export function moscowDayRange(
  dateFrom?: string | null,
  dateTo?: string | null
): { gte?: Date; lt?: Date } {
  return {
    ...(dateFrom && { gte: parseMoscowDateTime(dateFrom, "00:00") }),
    ...(dateTo && { lt: new Date(parseMoscowDateTime(dateTo, "00:00").getTime() + DAY_MS) }),
  };
}
