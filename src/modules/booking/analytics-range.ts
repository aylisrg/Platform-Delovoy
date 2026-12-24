import { parseMoscowDateTime, toISODate } from "@/lib/format";

export type AnalyticsPeriod = "week" | "month" | "quarter";

const DAY_MS = 24 * 3_600_000;

/**
 * Границы отчёта «за неделю / месяц / квартал» — календарные дни парка (МСК),
 * последний день — сегодня.
 *
 * `from`/`to` сравниваются с `Booking.date` (полночь UTC календарного дня),
 * `fromInstant` — с моментами вроде `FinancialTransaction.createdAt`.
 */
export function getAnalyticsRange(period: AnalyticsPeriod, now: Date = new Date()) {
  const to = new Date(toISODate(now));
  const from = new Date(to);
  if (period === "week") from.setUTCDate(from.getUTCDate() - 7);
  else if (period === "month") from.setUTCMonth(from.getUTCMonth() - 1);
  else from.setUTCMonth(from.getUTCMonth() - 3);

  return {
    from,
    to,
    fromInstant: parseMoscowDateTime(from.toISOString().slice(0, 10), "00:00"),
    /** Дней в отчёте, включая сегодняшний. */
    days: Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1,
  };
}
