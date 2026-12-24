import { toISODate } from "@/lib/format";

const DAY_MS = 86_400_000;

export type DateOption = { value: string; label: string };

/**
 * Ближайшие дни по Москве. Контейнер бота живёт в UTC: `toISOString()` с 00:00
 * до 03:00 МСК ставил первым вчерашний день.
 */
export function upcomingDates(days: number, now: Date = new Date()): DateOption[] {
  return Array.from({ length: days }, (_, i) => {
    const date = new Date(now.getTime() + i * DAY_MS);
    return {
      value: toISODate(date),
      label: date.toLocaleDateString("ru-RU", {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone: "Europe/Moscow",
      }),
    };
  });
}

/** «пятница, 25 декабря» для календарной даты YYYY-MM-DD. */
export function formatDayLong(date: string): string {
  return new Date(date).toLocaleDateString("ru-RU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}
