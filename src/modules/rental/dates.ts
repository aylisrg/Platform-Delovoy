import { toISODate } from "@/lib/format";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Сколько календарных дней осталось до даты (0 — сегодня, меньше нуля — прошла).
 * Срок платежа и конец договора лежат в БД полночью UTC этого дня, а «сегодня»
 * считаем по Москве: разница в миллисекундах уже с утра объявляла день оплаты
 * просрочкой, а последний день договора — истёкшим.
 */
export function calendarDaysUntil(date: Date | string, now: Date = new Date()): number {
  const target = Date.parse(new Date(date).toISOString().slice(0, 10));
  const today = Date.parse(toISODate(now));
  return Math.round((target - today) / DAY_MS);
}
