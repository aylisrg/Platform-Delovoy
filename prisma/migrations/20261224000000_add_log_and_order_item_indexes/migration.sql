-- Индексы под реальные выборки: журнал событий читают по дате и по источнику за
-- период, состав заказа — по orderId (внешний ключ в Postgres сам индекс не создаёт).
CREATE INDEX "SystemEvent_source_createdAt_idx" ON "SystemEvent"("source", "createdAt");
CREATE INDEX "SystemEvent_createdAt_idx" ON "SystemEvent"("createdAt");
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");
