/**
 * Парки одной CRM аренды. Таблицы общие, данные разделяет parkSlug, а доступ —
 * раздел админки: «rental» у Делового и строгий «nedelovoy» у НеДеловой.
 */
export const PARK_SLUGS = ["delovoy", "nedelovoy"] as const;

export type ParkSlug = (typeof PARK_SLUGS)[number];

/** У каждого парка свои маршруты: они же проверяют доступ и фильтруют данные. */
export type RentalApiBase = "/api/rental" | "/api/nedelovoy";

/** Подставляется в письма как {{parkAddress}}. */
export const PARK_ADDRESS: Record<ParkSlug, string> = {
  delovoy: "Селятино, Московская область, Бизнес-парк «Деловой»",
  nedelovoy: "Бизнес-парк «НеДеловой»",
};

/** В БД parkSlug — строка; неизвестное значение трактуем как основной парк. */
export function toParkSlug(value: string | null | undefined): ParkSlug {
  return PARK_SLUGS.find((slug) => slug === value) ?? "delovoy";
}
