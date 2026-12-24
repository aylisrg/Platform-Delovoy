import type { DateRange } from "./types";

/** На сколько дней хватит баланса при среднем дневном расходе за выбранный период. */
export function balanceDaysLeft(balance: number, spent: number, period: DateRange): number | null {
  if (spent <= 0) return null;
  const periodDays = (Date.parse(period.dateTo) - Date.parse(period.dateFrom)) / 86_400_000 + 1;
  return Math.round(balance / (spent / periodDays));
}
