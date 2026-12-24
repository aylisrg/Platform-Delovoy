import { prisma } from "@/lib/db";
import { Prisma } from "@prisma/client";
import type { MovementType, ReferenceType } from "@prisma/client";
import { InventoryError } from "./errors";
import type { UpdateReceiptInput, DeleteReceiptInput } from "./types";

/**
 * Блокирует строки товаров до конца транзакции. Звать первым запросом, до
 * чтения остатка и партий и до вставки строк, ссылающихся на товар.
 *
 * Партии меняются по схеме «прочитал → посчитал → записал»: без блокировки две
 * параллельные операции читают один остаток, и вторая затирает первую. Порядок
 * по id общий для всех, иначе две корзины с одними товарами взаимно блокируются.
 */
export async function lockSkus(
  tx: Prisma.TransactionClient,
  skuIds: string[]
): Promise<void> {
  const ids = [...new Set(skuIds)];
  if (ids.length === 0) return;
  await tx.$queryRaw`
    SELECT id FROM "InventorySku"
    WHERE id IN (${Prisma.join(ids)})
    ORDER BY id
    FOR UPDATE
  `;
}

/** Сколько товара числится в партиях — от этого числа считается остаток. */
export async function getBatchStock(
  tx: Prisma.TransactionClient,
  skuId: string
): Promise<number> {
  const agg = await tx.stockBatch.aggregate({
    where: { skuId, isExhausted: false },
    _sum: { remainingQty: true },
  });
  return agg._sum.remainingQty ?? 0;
}

/**
 * Списывает количество из партий: сначала с ближайшим сроком, затем старые.
 * Строка товара должна быть заблокирована (`lockSkus`). Если партий не хватает,
 * списывает сколько есть — недостачу по сумме `quantity` проверяет вызывающий.
 * Партии из `firstFrom` идут раньше остальных.
 */
export async function takeFromBatches(
  tx: Prisma.TransactionClient,
  skuId: string,
  quantity: number,
  firstFrom: string[] = []
): Promise<Array<{ batchId: string; quantity: number }>> {
  const batches = await tx.stockBatch.findMany({
    where: { skuId, isExhausted: false, remainingQty: { gt: 0 } },
    orderBy: [{ expiresAt: "asc" }, { receiptDate: "asc" }],
  });
  // Сортировка устойчива: внутри групп порядок по срокам сохраняется.
  if (firstFrom.length > 0) {
    batches.sort((a, b) => Number(firstFrom.includes(b.id)) - Number(firstFrom.includes(a.id)));
  }

  const taken: Array<{ batchId: string; quantity: number }> = [];
  let remaining = quantity;
  for (const batch of batches) {
    if (remaining <= 0) break;
    const take = Math.min(batch.remainingQty, remaining);
    const newRemainingQty = batch.remainingQty - take;
    await tx.stockBatch.update({
      where: { id: batch.id },
      data: { remainingQty: newRemainingQty, isExhausted: newRemainingQty === 0 },
    });
    taken.push({ batchId: batch.id, quantity: take });
    remaining -= take;
  }
  return taken;
}

/** Прибавка — новая партия, убыль — из имеющихся. Возвращает изменения по партиям. */
export async function applyBatchDelta(
  tx: Prisma.TransactionClient,
  skuId: string,
  delta: number
): Promise<Array<{ batchId: string; delta: number }>> {
  if (delta > 0) {
    const batch = await tx.stockBatch.create({
      data: { skuId, initialQty: delta, remainingQty: delta, receiptDate: new Date() },
    });
    return [{ batchId: batch.id, delta }];
  }
  const taken = await takeFromBatches(tx, skuId, -delta);
  return taken.map((t) => ({ batchId: t.batchId, delta: -t.quantity }));
}

/** Пишет в журнал по строке на партию; `balanceAfter` — остаток после всей операции. */
export async function recordStockMovements(
  tx: Prisma.TransactionClient,
  parts: Array<{ batchId: string | null; delta: number }>,
  movement: {
    skuId: string;
    type: MovementType;
    balanceAfter: number;
    referenceType: ReferenceType;
    referenceId: string;
    performedById: string;
    note: string;
  }
): Promise<void> {
  let balance = movement.balanceAfter - parts.reduce((sum, p) => sum + p.delta, 0);
  for (const { batchId, delta } of parts) {
    balance += delta;
    await tx.stockMovement.create({
      data: { ...movement, batchId, delta, balanceAfter: balance },
    });
  }
}

/**
 * Recalculate InventorySku.stockQuantity as the sum of remainingQty across all
 * non-exhausted StockBatches for the given SKU, within a Prisma transaction.
 *
 * Invariant: SUM(batch.remainingQty WHERE skuId = X AND isExhausted = false)
 *            === InventorySku.stockQuantity
 *
 * Must be called at the end of every mutation that changes batch quantities
 * (receive, edit receipt, delete receipt, sale, return, adjust, void, write-off).
 *
 * @returns summary of the recalculation
 */
export async function recalculateStock(
  tx: Prisma.TransactionClient,
  skuId: string
): Promise<{ skuId: string; newStockQuantity: number; batchesCount: number }> {
  const agg = await tx.stockBatch.aggregate({
    where: { skuId, isExhausted: false },
    _sum: { remainingQty: true },
    _count: true,
  });

  const newStockQuantity = agg._sum.remainingQty ?? 0;

  await tx.inventorySku.update({
    where: { id: skuId },
    data: { stockQuantity: newStockQuantity },
  });

  return {
    skuId,
    newStockQuantity,
    batchesCount: agg._count,
  };
}

/**
 * Edit an existing legacy receipt transaction (RECEIPT or INITIAL).
 *
 * Updates the parent InventoryTransaction (quantity, receivedAt, note) and
 * cascade-updates the linked StockBatch (via receiptTxId), then recalculates
 * sku.stockQuantity.
 *
 * Safety:
 *  - Refuses to reduce quantity below what has already been consumed from the batch
 *    (otherwise stock would go negative).
 *  - Rejects editing a voided transaction.
 *  - Rejects editing non-RECEIPT/INITIAL transactions.
 */
export async function updateReceipt(
  receiptTxId: string,
  input: UpdateReceiptInput,
  performedById: string
): Promise<{ receiptId: string; skuId: string; newStockQuantity: number; delta: number }> {
  const existing = await prisma.inventoryTransaction.findUnique({
    where: { id: receiptTxId },
  });
  if (!existing) {
    throw new InventoryError("RECEIPT_NOT_FOUND", "Приход не найден");
  }
  if (existing.isVoided) {
    throw new InventoryError(
      "RECEIPT_VOIDED",
      "Нельзя редактировать аннулированный приход"
    );
  }
  if (existing.type !== "RECEIPT" && existing.type !== "INITIAL") {
    throw new InventoryError(
      "NOT_A_RECEIPT",
      "Редактирование поддерживается только для приходов (RECEIPT/INITIAL)"
    );
  }

  return prisma.$transaction(async (tx) => {
    await lockSkus(tx, [existing.skuId]);
    // Перечитываем под блокировкой: параллельная правка могла сменить количество.
    const current = await tx.inventoryTransaction.findUnique({
      where: { id: receiptTxId },
      select: { quantity: true, isVoided: true },
    });
    if (!current || current.isVoided) {
      throw new InventoryError(
        "RECEIPT_VOIDED",
        "Нельзя редактировать аннулированный приход"
      );
    }
    const newQuantity = input.quantity ?? current.quantity;
    const newReceivedAt = input.receivedAt ?? existing.receivedAt ?? existing.createdAt;
    const delta = newQuantity - current.quantity;

    // Find the batch linked to this receipt (may be null for legacy pre-backfill receipts).
    const batch = await tx.stockBatch.findFirst({
      where: { receiptTxId },
    });
    let batchId = batch?.id ?? null;

    if (batch) {
      const consumed = batch.initialQty - batch.remainingQty;
      if (newQuantity < consumed) {
        throw new InventoryError(
          "RECEIPT_PARTIALLY_SOLD",
          `Нельзя уменьшить приход до ${newQuantity}: уже списано ${consumed}`
        );
      }
      const newRemaining = batch.remainingQty + delta;
      await tx.stockBatch.update({
        where: { id: batch.id },
        data: {
          initialQty: newQuantity,
          remainingQty: newRemaining,
          isExhausted: newRemaining === 0,
          receiptDate: newReceivedAt,
        },
      });
    } else if (delta !== 0) {
      // No linked batch (historical). Create a compensating batch to keep invariant.
      // Historical stockQuantity was set by legacy receiveStock which didn't create a batch.
      // We create a fresh batch representing the delta only, not the full quantity, because
      // we don't know what part of stockQuantity originated from this specific receipt.
      if (delta > 0) {
        const created = await tx.stockBatch.create({
          data: {
            skuId: existing.skuId,
            receiptTxId,
            initialQty: delta,
            remainingQty: delta,
            receiptDate: newReceivedAt,
          },
        });
        batchId = created.id;
      } else {
        // Cannot safely subtract without a source batch; refuse to avoid corruption.
        throw new InventoryError(
          "RECEIPT_NOT_LINKED_TO_BATCH",
          "Нельзя уменьшить приход без связанной партии (legacy data). Аннулируйте приход и создайте новый."
        );
      }
    }

    // Update the transaction itself.
    await tx.inventoryTransaction.update({
      where: { id: receiptTxId },
      data: {
        quantity: newQuantity,
        receivedAt: newReceivedAt,
        ...(input.note !== undefined && { note: input.note }),
      },
    });

    const { newStockQuantity } = await recalculateStock(tx, existing.skuId);

    if (delta !== 0) {
      await recordStockMovements(tx, [{ batchId, delta }], {
        skuId: existing.skuId,
        type: "MANUAL_CORRECTION",
        balanceAfter: newStockQuantity,
        referenceType: "RECEIPT",
        referenceId: receiptTxId,
        performedById,
        note: `Правка прихода: ${delta > 0 ? "+" : ""}${delta}`,
      });
    }

    return {
      receiptId: receiptTxId,
      skuId: existing.skuId,
      newStockQuantity,
      delta,
    };
  });
}

/**
 * Hard-delete a legacy receipt transaction.
 * - If the linked batch still has remainingQty === initialQty (nothing sold from it),
 *   delete batch + tx and recalc.
 * - If partially consumed, refuse (409).
 */
export async function deleteReceipt(
  receiptTxId: string,
  performedById: string,
  input: DeleteReceiptInput
): Promise<{ receiptId: string; skuId: string; newStockQuantity: number }> {
  const existing = await prisma.inventoryTransaction.findUnique({
    where: { id: receiptTxId },
  });
  if (!existing) {
    throw new InventoryError("RECEIPT_NOT_FOUND", "Приход не найден");
  }
  if (existing.type !== "RECEIPT" && existing.type !== "INITIAL") {
    throw new InventoryError(
      "NOT_A_RECEIPT",
      "Удаление поддерживается только для приходов (RECEIPT/INITIAL)"
    );
  }

  return prisma.$transaction(async (tx) => {
    await lockSkus(tx, [existing.skuId]);
    const batch = await tx.stockBatch.findFirst({ where: { receiptTxId } });
    if (batch) {
      const consumed = batch.initialQty - batch.remainingQty;
      if (consumed > 0) {
        throw new InventoryError(
          "RECEIPT_PARTIALLY_SOLD",
          `Нельзя удалить приход: уже списано ${consumed} из ${batch.initialQty}`
        );
      }
      await tx.stockMovement.deleteMany({ where: { batchId: batch.id } });
      await tx.stockBatch.delete({ where: { id: batch.id } });
    }

    await tx.inventoryTransaction.delete({ where: { id: receiptTxId } });

    const { newStockQuantity } = await recalculateStock(tx, existing.skuId);

    void performedById;
    void input;

    return {
      receiptId: receiptTxId,
      skuId: existing.skuId,
      newStockQuantity,
    };
  });
}
