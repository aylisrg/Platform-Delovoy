-- Данные под новые правила; схема не меняется, повторный запуск ничего не добавит.

-- 1. Напоминания «НеДелового» раньше шли по настройкам «Делового». Теперь у парка
--    своя строка: без копии она создалась бы выключенной, и письма бы прекратились.
INSERT INTO "RentalNotificationSettings" (
  "id", "parkSlug", "preReminderDays", "escalationDaysAfter", "autoSendEnabled", "fromEmail", "fromName",
  "bankDetails", "managerName", "managerPhone", "escalationTelegramEnabled", "updatedAt"
)
SELECT
  'rental-settings-nedelovoy', 'nedelovoy', "preReminderDays", "escalationDaysAfter", "autoSendEnabled", "fromEmail", "fromName",
  "bankDetails", "managerName", "managerPhone", "escalationTelegramEnabled", CURRENT_TIMESTAMP
FROM "RentalNotificationSettings"
WHERE "parkSlug" = 'delovoy'
ON CONFLICT ("parkSlug") DO NOTHING;

-- 2. Журнал писем не записывал парк, и письма «НеДелового» видны «Деловому».
UPDATE "EmailLog" AS e
SET "parkSlug" = c."parkSlug"
FROM "RentalContract" AS c
WHERE c."id" = e."contractId" AND e."parkSlug" <> c."parkSlug";

-- 3. Остаток теперь всегда равен сумме партий. Начальный остаток товара и прибавка
--    по инвентаризации записывались мимо партий — заводим на разницу партию, иначе
--    первая же продажа такого товара получила бы отказ.
INSERT INTO "StockBatch" ("id", "skuId", "initialQty", "remainingQty", "receiptDate")
SELECT
  'opening-' || s."id", s."id",
  s."stockQuantity" - COALESCE(b."qty", 0), s."stockQuantity" - COALESCE(b."qty", 0), s."createdAt"
FROM "InventorySku" AS s
LEFT JOIN (
  SELECT "skuId", SUM("remainingQty")::int AS "qty" FROM "StockBatch" WHERE NOT "isExhausted" GROUP BY "skuId"
) AS b ON b."skuId" = s."id"
WHERE s."stockQuantity" > COALESCE(b."qty", 0)
ON CONFLICT ("id") DO NOTHING;
