type AuditSku = { id: string; name: string; stockQuantity: number };
type SavedCount = { skuId: string; actualQty: number };

/**
 * Какие подсчёты отправить на сервер.
 *
 * Сервер запоминает остаток на момент отправки и поправкой считает разницу с
 * ним. Поэтому уже сохранённую и не изменённую строку повторно не шлём: после
 * продажи она превратилась бы в ложный излишек. Нетронутая строка означает
 * «совпадает с системой», `skus` для неё должны быть только что прочитаны.
 */
export function buildAuditCounts(
  skus: AuditSku[],
  inputs: Record<string, string>,
  saved: SavedCount[]
): { counts: SavedCount[]; invalid: string[] } {
  const savedQty = new Map(saved.map((c) => [c.skuId, c.actualQty]));
  const counts: SavedCount[] = [];
  const invalid: string[] = [];

  for (const sku of skus) {
    const input = inputs[sku.id]?.trim();
    if (input === undefined) {
      if (sku.stockQuantity > 0 && !savedQty.has(sku.id)) {
        counts.push({ skuId: sku.id, actualQty: sku.stockQuantity });
      }
      continue;
    }
    // Пустое поле — «не посчитали», а не ноль: ноль списал бы весь остаток.
    const actualQty = Number(input);
    if (input === "" || !Number.isInteger(actualQty) || actualQty < 0) {
      invalid.push(sku.name);
    } else if (savedQty.get(sku.id) !== actualQty) {
      counts.push({ skuId: sku.id, actualQty });
    }
  }
  return { counts, invalid };
}
