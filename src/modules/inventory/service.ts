import { prisma } from "@/lib/db";
import { moscowDayRange } from "@/lib/moscow-day-range";
import { Prisma } from "@prisma/client";
import type { InventoryTransaction } from "@prisma/client";
import {
  applyBatchDelta,
  getBatchStock,
  lockSkus,
  recalculateStock,
  recordStockMovements,
  takeFromBatches,
} from "./stock";
import { InventoryError } from "./errors";
import type {
  CreateSkuInput,
  UpdateSkuInput,
  ReceiveInput,
  AdjustInput,
  TransactionFilter,
  BookingItemInput,
  BookingItemSnapshot,
  InventoryAnalytics,
  ReceiptHistoryRow,
} from "./types";

// === SKU MANAGEMENT ===

function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/**
 * True if the error is a Prisma P2002 unique constraint violation
 * triggered by the partial functional index on InventorySku.name.
 */
function isUniqueNameViolation(e: unknown): boolean {
  if (!(e instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (e.code !== "P2002") return false;
  const meta = (e.meta ?? {}) as Record<string, unknown>;
  // For functional/partial indexes, Prisma may surface the index name in `target`
  // instead of an array of column names. Match either column "name" or our index slug.
  const target = meta.target;
  if (Array.isArray(target)) {
    return target.includes("name");
  }
  if (typeof target === "string") {
    return target.includes("name");
  }
  // Fallback: any P2002 inside SKU mutations is treated as a name conflict —
  // safer to surface a typed error than to leak a raw Prisma error to the client.
  return true;
}

export async function listPublicSkus() {
  return prisma.inventorySku.findMany({
    where: { isActive: true },
    select: {
      id: true,
      name: true,
      category: true,
      unit: true,
      price: true,
      stockQuantity: true,
      isActive: true,
    },
    orderBy: [{ category: "asc" }, { name: "asc" }],
  });
}

export async function listAllSkus(filter?: {
  category?: string;
  isActive?: boolean;
}) {
  return prisma.inventorySku.findMany({
    where: {
      ...(filter?.category && { category: filter.category }),
      ...(filter?.isActive !== undefined && { isActive: filter.isActive }),
    },
    orderBy: [{ category: "asc" }, { name: "asc" }],
  });
}

export async function getSku(id: string) {
  return prisma.inventorySku.findUnique({ where: { id } });
}

export async function createSku(
  input: CreateSkuInput,
  performedById: string
) {
  const { initialStock, ...skuData } = input;
  const normalizedName = normalizeName(skuData.name);

  const duplicate = await prisma.inventorySku.findFirst({
    where: {
      name: { equals: normalizedName, mode: "insensitive" },
      isActive: true,
    },
  });
  if (duplicate) {
    throw new InventoryError(
      "SKU_DUPLICATE",
      `Товар "${duplicate.name}" уже существует`,
      { existingSkuId: duplicate.id, existingSkuName: duplicate.name }
    );
  }

  const sku = await prisma.$transaction(async (tx) => {
    let created;
    try {
      created = await tx.inventorySku.create({
        data: {
          name: normalizedName,
          category: skuData.category,
          unit: skuData.unit ?? "шт",
          price: skuData.price,
          lowStockThreshold: skuData.lowStockThreshold ?? 5,
          stockQuantity: initialStock ?? 0,
        },
      });
    } catch (e) {
      // Race condition: another concurrent create won the unique-index check.
      // Surface the same SKU_DUPLICATE error as the pre-flight check above.
      if (isUniqueNameViolation(e)) {
        const dup = await tx.inventorySku.findFirst({
          where: {
            name: { equals: normalizedName, mode: "insensitive" },
            isActive: true,
          },
        });
        throw new InventoryError(
          "SKU_DUPLICATE",
          `Товар "${dup?.name ?? normalizedName}" уже существует`,
          { existingSkuId: dup?.id, existingSkuName: dup?.name }
        );
      }
      throw e;
    }

    if (initialStock && initialStock > 0) {
      const receivedAt = new Date();
      const transaction = await tx.inventoryTransaction.create({
        data: {
          skuId: created.id,
          type: "INITIAL",
          quantity: initialStock,
          performedById,
          note: "Начальный остаток",
          receivedAt,
        },
      });
      // Остаток считается по партиям: без партии первая же продажа обнулила бы его.
      const batch = await tx.stockBatch.create({
        data: {
          skuId: created.id,
          receiptTxId: transaction.id,
          initialQty: initialStock,
          remainingQty: initialStock,
          receiptDate: receivedAt,
        },
      });
      await recordStockMovements(tx, [{ batchId: batch.id, delta: initialStock }], {
        skuId: created.id,
        type: "RECEIPT",
        balanceAfter: initialStock,
        referenceType: "RECEIPT",
        referenceId: transaction.id,
        performedById,
        note: "Начальный остаток",
      });
    }

    return created;
  });

  return sku;
}

export async function updateSku(id: string, input: UpdateSkuInput) {
  const existing = await getSku(id);
  if (!existing) throw new InventoryError("SKU_NOT_FOUND", "Товар не найден");

  let normalizedName = existing.name;
  if (input.name !== undefined) {
    normalizedName = normalizeName(input.name);
    const duplicate = await prisma.inventorySku.findFirst({
      where: {
        name: { equals: normalizedName, mode: "insensitive" },
        isActive: true,
        NOT: { id }, // exclude the SKU being updated
      },
    });
    if (duplicate) {
      throw new InventoryError(
        "SKU_DUPLICATE",
        `Товар "${duplicate.name}" уже существует`,
        { existingSkuId: duplicate.id, existingSkuName: duplicate.name }
      );
    }
  }

  try {
    return await prisma.inventorySku.update({
      where: { id },
      data: {
        ...(input.name !== undefined && { name: normalizedName }),
        ...(input.category !== undefined && { category: input.category }),
        ...(input.unit !== undefined && { unit: input.unit }),
        ...(input.price !== undefined && { price: input.price }),
        ...(input.lowStockThreshold !== undefined && {
          lowStockThreshold: input.lowStockThreshold,
        }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
      },
    });
  } catch (e) {
    // Race condition with the partial unique index — re-surface as SKU_DUPLICATE.
    if (isUniqueNameViolation(e)) {
      const dup = await prisma.inventorySku.findFirst({
        where: {
          name: { equals: normalizedName, mode: "insensitive" },
          isActive: true,
          NOT: { id },
        },
      });
      throw new InventoryError(
        "SKU_DUPLICATE",
        `Товар "${dup?.name ?? normalizedName}" уже существует`,
        { existingSkuId: dup?.id, existingSkuName: dup?.name }
      );
    }
    throw e;
  }
}

export async function archiveSku(id: string) {
  const existing = await getSku(id);
  if (!existing) throw new InventoryError("SKU_NOT_FOUND", "Товар не найден");

  return prisma.inventorySku.update({
    where: { id },
    data: { isActive: false },
    select: { id: true, isActive: true },
  });
}

// === RECEIPT (incoming stock) ===

export async function receiveStock(input: ReceiveInput, performedById: string) {
  const sku = await getSku(input.skuId);
  if (!sku || !sku.isActive)
    throw new InventoryError("SKU_NOT_FOUND", "Товар не найден или неактивен");

  const result = await prisma.$transaction(async (tx) => {
    await lockSkus(tx, [input.skuId]);
    const effectiveReceivedAt = input.receivedAt ?? new Date();

    const transaction = await tx.inventoryTransaction.create({
      data: {
        skuId: input.skuId,
        type: "RECEIPT",
        quantity: input.quantity,
        performedById,
        note: input.note,
        receivedAt: effectiveReceivedAt,
      },
    });

    // Create StockBatch linked to this RECEIPT tx (required for invariant and edit cascade).
    const batch = await tx.stockBatch.create({
      data: {
        skuId: input.skuId,
        receiptTxId: transaction.id,
        initialQty: input.quantity,
        remainingQty: input.quantity,
        receiptDate: effectiveReceivedAt,
      },
    });

    const { newStockQuantity } = await recalculateStock(tx, input.skuId);

    await tx.stockMovement.create({
      data: {
        skuId: input.skuId,
        batchId: batch.id,
        type: "RECEIPT",
        delta: input.quantity,
        balanceAfter: newStockQuantity,
        referenceType: "RECEIPT",
        referenceId: transaction.id,
        performedById,
        note: input.note ?? `Приход +${input.quantity}`,
      },
    });

    return {
      transactionId: transaction.id,
      skuId: input.skuId,
      newStockQuantity,
    };
  });

  return result;
}

/**
 * Receive stock by free-text name.
 * Finds existing SKU by name (case-insensitive) or creates a new one.
 * receivedAt — фактическая дата прихода (AC-3.1). Fallback — текущая дата.
 */
export async function receiveStockByName(
  name: string,
  quantity: number,
  note: string | undefined,
  performedById: string,
  receivedAt?: Date
) {
  const effectiveReceivedAt = receivedAt ?? new Date();
  const normalizedName = normalizeName(name);

  const existing = await prisma.inventorySku.findFirst({
    where: {
      name: { equals: normalizedName, mode: "insensitive" },
      isActive: true,
    },
  });

  return prisma.$transaction(async (tx) => {
    let skuId: string;
    let newStockQuantity: number;
    const isNewSku = !existing;

    if (existing) {
      // SKU exists — record RECEIPT, create linked batch, recalc stock
      skuId = existing.id;
      await lockSkus(tx, [skuId]);
      const transaction = await tx.inventoryTransaction.create({
        data: { skuId, type: "RECEIPT", quantity, performedById, note, receivedAt: effectiveReceivedAt },
      });

      const batch = await tx.stockBatch.create({
        data: {
          skuId,
          receiptTxId: transaction.id,
          initialQty: quantity,
          remainingQty: quantity,
          receiptDate: effectiveReceivedAt,
        },
      });

      const recalc = await recalculateStock(tx, skuId);
      newStockQuantity = recalc.newStockQuantity;

      await tx.stockMovement.create({
        data: {
          skuId,
          batchId: batch.id,
          type: "RECEIPT",
          delta: quantity,
          balanceAfter: newStockQuantity,
          referenceType: "RECEIPT",
          referenceId: transaction.id,
          performedById,
          note: note ?? `Приход: ${name} +${quantity}`,
        },
      });
    } else {
      // New item — create SKU + INITIAL transaction + linked batch
      let sku;
      try {
        sku = await tx.inventorySku.create({
          data: {
            name: normalizedName,
            category: "Товары",
            unit: "шт",
            price: 0,
            stockQuantity: 0, // real value comes from recalculateStock below
            lowStockThreshold: 5,
          },
        });
      } catch (e) {
        // Race: another concurrent receive created the same SKU between findFirst and create.
        if (isUniqueNameViolation(e)) {
          const dup = await tx.inventorySku.findFirst({
            where: {
              name: { equals: normalizedName, mode: "insensitive" },
              isActive: true,
            },
          });
          throw new InventoryError(
            "SKU_DUPLICATE",
            `Товар "${dup?.name ?? normalizedName}" уже существует`,
            { existingSkuId: dup?.id, existingSkuName: dup?.name }
          );
        }
        throw e;
      }
      skuId = sku.id;
      const transaction = await tx.inventoryTransaction.create({
        data: { skuId, type: "INITIAL", quantity, performedById, note: note ?? "Первый приход", receivedAt: effectiveReceivedAt },
      });

      const batch = await tx.stockBatch.create({
        data: {
          skuId,
          receiptTxId: transaction.id,
          initialQty: quantity,
          remainingQty: quantity,
          receiptDate: effectiveReceivedAt,
        },
      });

      const recalc = await recalculateStock(tx, skuId);
      newStockQuantity = recalc.newStockQuantity;

      await tx.stockMovement.create({
        data: {
          skuId,
          batchId: batch.id,
          type: "RECEIPT",
          delta: quantity,
          balanceAfter: newStockQuantity,
          referenceType: "RECEIPT",
          referenceId: transaction.id,
          performedById,
          note: note ?? `Начальный остаток: ${name} +${quantity}`,
        },
      });
    }

    return { skuId, newStockQuantity, name, isNewSku };
  });
}

/**
 * List the last N RECEIPT and INITIAL transactions, sorted by receivedAt desc.
 * Falls back to createdAt for rows where receivedAt is null (AC-3.4).
 */
export async function listReceipts(limit = 50): Promise<ReceiptHistoryRow[]> {
  const rows = await prisma.inventoryTransaction.findMany({
    where: {
      type: { in: ["RECEIPT", "INITIAL"] },
      isVoided: false,
    },
    include: {
      sku: { select: { name: true } },
    },
    orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }],
    take: limit,
  });

  const userIds = [...new Set(rows.map((r) => r.performedById))];
  const users = await prisma.user.findMany({
    where: { id: { in: userIds } },
    select: { id: true, name: true },
  });
  const userMap = new Map(users.map((u) => [u.id, u.name]));

  return rows.map((r) => ({
    id: r.id,
    skuId: r.skuId,
    skuName: r.sku.name,
    type: r.type as "RECEIPT" | "INITIAL",
    quantity: r.quantity,
    note: r.note,
    performedById: r.performedById,
    performedByName: userMap.get(r.performedById) ?? null,
    receivedAt: (r.receivedAt ?? r.createdAt).toISOString(),
    createdAt: r.createdAt.toISOString(),
  }));
}

// === ADJUSTMENT (inventory correction) ===

export async function adjustStock(input: AdjustInput, performedById: string) {
  const sku = await getSku(input.skuId);
  if (!sku) throw new InventoryError("SKU_NOT_FOUND", "Товар не найден");

  if (input.targetQuantity === sku.stockQuantity) {
    throw new InventoryError(
      "NO_CHANGE",
      "Целевой остаток совпадает с текущим"
    );
  }

  const result = await prisma.$transaction(async (tx) => {
    await lockSkus(tx, [input.skuId]);
    // Перечитываем под блокировкой: пока открыт экран, товар могли продать.
    const current = await tx.inventorySku.findUnique({
      where: { id: input.skuId },
      select: { stockQuantity: true },
    });
    if (!current) throw new InventoryError("SKU_NOT_FOUND", "Товар не найден");
    const delta = input.targetQuantity - current.stockQuantity;

    const transaction = await tx.inventoryTransaction.create({
      data: {
        skuId: input.skuId,
        type: "ADJUSTMENT",
        quantity: Math.abs(delta),
        performedById,
        note: `${input.note} (${delta > 0 ? "+" : ""}${delta} шт)`,
      },
    });

    // Считаем от партий, а не от stockQuantity: у старых товаров они расходятся,
    // и остаток после пересчёта не совпал бы с введённым.
    const parts = await applyBatchDelta(
      tx,
      input.skuId,
      input.targetQuantity - (await getBatchStock(tx, input.skuId))
    );
    const { newStockQuantity } = await recalculateStock(tx, input.skuId);
    await recordStockMovements(tx, parts, {
      skuId: input.skuId,
      type: "MANUAL_CORRECTION",
      balanceAfter: newStockQuantity,
      referenceType: "MANUAL",
      referenceId: transaction.id,
      performedById,
      note: input.note,
    });

    return {
      transactionId: transaction.id,
      skuId: input.skuId,
      previousStock: current.stockQuantity,
      newStockQuantity,
      delta,
    };
  });

  return result;
}

// === TRANSACTIONS ===

export async function listTransactions(filter: TransactionFilter) {
  const page = filter.page ?? 1;
  const perPage = filter.perPage ?? 50;

  const where: Prisma.InventoryTransactionWhereInput = {
    ...(filter.skuId && { skuId: filter.skuId }),
    ...(filter.type && { type: filter.type }),
    ...(filter.bookingId && { bookingId: filter.bookingId }),
    ...(filter.moduleSlug && { moduleSlug: filter.moduleSlug }),
    ...(filter.isVoided !== undefined && { isVoided: filter.isVoided }),
    ...((filter.dateFrom || filter.dateTo) && {
      createdAt: moscowDayRange(filter.dateFrom, filter.dateTo),
    }),
  };

  const [transactions, total] = await Promise.all([
    prisma.inventoryTransaction.findMany({
      where,
      include: { sku: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * perPage,
      take: perPage,
    }),
    prisma.inventoryTransaction.count({ where }),
  ]);

  return { transactions, total, page, perPage };
}

export async function voidTransaction(
  id: string,
  performedById: string,
  note?: string
) {
  const transaction = await prisma.inventoryTransaction.findUnique({
    where: { id },
  });

  if (!transaction)
    throw new InventoryError("TRANSACTION_NOT_FOUND", "Транзакция не найдена");
  if (transaction.isVoided)
    throw new InventoryError(
      "TRANSACTION_ALREADY_VOIDED",
      "Транзакция уже аннулирована"
    );

  const result = await prisma.$transaction(async (tx) => {
    await lockSkus(tx, [transaction.skuId]);
    // Условие в самом UPDATE: повторное нажатие не аннулирует операцию дважды.
    const claimed = await tx.inventoryTransaction.updateMany({
      where: { id, isVoided: false },
      data: {
        isVoided: true,
        note: note
          ? `${transaction.note ?? ""} | Аннулировано: ${note}`
          : transaction.note,
      },
    });
    if (claimed.count === 0)
      throw new InventoryError(
        "TRANSACTION_ALREADY_VOIDED",
        "Транзакция уже аннулирована"
      );

    const stockEffect = await getVoidEffect(tx, transaction);
    const sku = await tx.inventorySku.findUnique({
      where: { id: transaction.skuId },
      select: { stockQuantity: true },
    });
    if ((sku?.stockQuantity ?? 0) + stockEffect < 0) {
      throw new InventoryError(
        "STOCK_WOULD_GO_NEGATIVE",
        "Аннулирование приведёт к отрицательному остатку"
      );
    }

    // Compensate batches so the invariant sum(batch.remainingQty) === sku.stockQuantity holds.
    const receiptBatch =
      transaction.type === "RECEIPT" || transaction.type === "INITIAL"
        ? await tx.stockBatch.findFirst({ where: { receiptTxId: id } })
        : null;
    let parts: Array<{ batchId: string; delta: number }>;
    if (receiptBatch) {
      // Voiding a receipt removes stock: zero out the associated batch (if unconsumed).
      const consumed = receiptBatch.initialQty - receiptBatch.remainingQty;
      if (consumed > 0) {
        throw new InventoryError(
          "RECEIPT_PARTIALLY_SOLD",
          `Нельзя аннулировать приход: уже списано ${consumed}`
        );
      }
      await tx.stockBatch.update({
        where: { id: receiptBatch.id },
        data: { remainingQty: 0, isExhausted: true },
      });
      parts = [{ batchId: receiptBatch.id, delta: -receiptBatch.remainingQty }];
    } else {
      // Нет своей партии (старый приход, продажа, возврат, корректировка):
      // прибавка заводит новую партию, убыль списывается по срокам.
      parts = await applyBatchDelta(tx, transaction.skuId, stockEffect);
    }

    const { newStockQuantity } = await recalculateStock(tx, transaction.skuId);
    await recordStockMovements(tx, parts, {
      skuId: transaction.skuId,
      // Отмена продажи уменьшает проданное, отмена возврата — восстанавливает:
      // статистика продаж считает SALE и RELEASE.
      type:
        transaction.type === "SALE"
          ? "RELEASE"
          : transaction.type === "RETURN"
            ? "SALE"
            : "MANUAL_CORRECTION",
      balanceAfter: newStockQuantity,
      referenceType: "MANUAL",
      referenceId: id,
      performedById,
      note: `Аннулирование операции${note ? `: ${note}` : ""}`,
    });

    return {
      transactionId: id,
      isVoided: true,
      skuId: transaction.skuId,
      newStockQuantity,
    };
  });

  return result;
}

async function getVoidEffect(
  tx: Prisma.TransactionClient,
  transaction: InventoryTransaction
): Promise<number> {
  const { type, quantity } = transaction;
  switch (type) {
    case "RECEIPT":
    case "INITIAL":
      return -quantity; // voiding a receipt removes stock
    case "SALE":
      return quantity; // voiding a sale restores stock
    case "RETURN":
      return -quantity; // voiding a return removes the restored stock
    case "ADJUSTMENT": {
      // quantity хранится без знака. Направление — в журнале движений, а у
      // корректировок до его появления — только в хвосте примечания «(-2 шт)».
      const movements = await tx.stockMovement.findMany({
        where: { referenceType: "MANUAL", referenceId: transaction.id },
        select: { delta: true },
      });
      if (movements.length > 0) {
        return -movements.reduce((sum, m) => sum + m.delta, 0);
      }
      const sign = transaction.note?.match(/\(([+-])\d+ шт\)$/)?.[1];
      if (!sign) {
        throw new InventoryError(
          "ADJUSTMENT_DIRECTION_UNKNOWN",
          "Не удалось определить направление корректировки. Исправьте остаток новой корректировкой."
        );
      }
      return sign === "+" ? -quantity : quantity;
    }
  }
}

// === BOOKING INTEGRATION ===

/**
 * Validate booking items and build snapshot for storage in metadata.
 * Does NOT deduct stock — called during PENDING booking creation.
 */
export async function validateAndSnapshotItems(
  items: BookingItemInput[]
): Promise<{ snapshots: BookingItemSnapshot[]; itemsTotal: number }> {
  if (items.length === 0)
    return { snapshots: [], itemsTotal: 0 };

  const skuIds = items.map((i) => i.skuId);
  const skus = await prisma.inventorySku.findMany({
    where: { id: { in: skuIds }, isActive: true },
    select: { id: true, name: true, price: true, stockQuantity: true },
  });

  if (skus.length !== items.length) {
    const foundIds = new Set(skus.map((s) => s.id));
    const missing = skuIds.filter((id) => !foundIds.has(id));
    throw new InventoryError(
      "INVALID_SKU",
      `Товары не найдены или неактивны: ${missing.join(", ")}`
    );
  }

  const insufficient = [];
  const snapshots: BookingItemSnapshot[] = [];
  let itemsTotal = 0;

  for (const item of items) {
    const sku = skus.find((s) => s.id === item.skuId)!;
    if (sku.stockQuantity < item.quantity) {
      insufficient.push({ name: sku.name, available: sku.stockQuantity });
    } else {
      const price = Number(sku.price);
      snapshots.push({
        skuId: sku.id,
        skuName: sku.name,
        quantity: item.quantity,
        priceAtBooking: sku.price.toString(),
      });
      itemsTotal += price * item.quantity;
    }
  }

  if (insufficient.length > 0) {
    throw new InventoryError(
      "INVENTORY_INSUFFICIENT",
      `Недостаточно товара: ${insufficient.map((i) => `${i.name} (доступно: ${i.available})`).join(", ")}`
    );
  }

  return { snapshots, itemsTotal };
}

/**
 * Deduct stock for confirmed booking items.
 * Called inside a prisma.$transaction.
 */
export async function saleBookingItems(
  tx: Prisma.TransactionClient,
  bookingId: string,
  moduleSlug: string,
  items: BookingItemSnapshot[],
  performedById: string
) {
  await lockSkus(tx, items.map((i) => i.skuId));

  for (const item of items) {
    // Re-check stock inside transaction (race condition protection)
    const sku = await tx.inventorySku.findUnique({
      where: { id: item.skuId },
      select: { stockQuantity: true, isActive: true },
    });

    if (!sku || sku.stockQuantity < item.quantity) {
      throw new InventoryError(
        "INVENTORY_INSUFFICIENT",
        `Недостаточно товара: ${item.skuName}`
      );
    }

    await tx.inventoryTransaction.create({
      data: {
        skuId: item.skuId,
        type: "SALE",
        quantity: item.quantity,
        bookingId,
        moduleSlug,
        performedById,
        note: `Продажа при бронировании ${bookingId}`,
      },
    });

    // Остаток старых товаров мог быть заведён без партии. Заводим недостающую,
    // иначе пересчёт по партиям обнулил бы и непроданную часть.
    const inBatches = await getBatchStock(tx, item.skuId);
    if (inBatches < item.quantity) {
      await applyBatchDelta(tx, item.skuId, sku.stockQuantity - inBatches);
    }

    const taken = await takeFromBatches(tx, item.skuId, item.quantity);
    const { newStockQuantity } = await recalculateStock(tx, item.skuId);
    await recordStockMovements(
      tx,
      taken.map((t) => ({ batchId: t.batchId, delta: -t.quantity })),
      {
        skuId: item.skuId,
        type: "SALE",
        balanceAfter: newStockQuantity,
        referenceType: "BOOKING",
        referenceId: bookingId,
        performedById,
        note: `Продажа при бронировании ${bookingId}`,
      }
    );
  }
}

/**
 * То же для брони, которую клиент уже оплатил онлайн: отказать поздно, деньги
 * приняты. Списывает то, что есть, и возвращает позиции, которых не хватило.
 */
export async function sellAvailableBookingItems(
  tx: Prisma.TransactionClient,
  bookingId: string,
  moduleSlug: string,
  items: BookingItemSnapshot[],
  performedById: string
): Promise<BookingItemSnapshot[]> {
  // Все товары сразу и в общем порядке: по одному две брони заблокировали бы друг друга.
  await lockSkus(tx, items.map((i) => i.skuId));

  const missing: BookingItemSnapshot[] = [];
  for (const item of items) {
    try {
      await saleBookingItems(tx, bookingId, moduleSlug, [item], performedById);
    } catch (err) {
      // Проверка остатка идёт до первой записи, поэтому транзакция цела.
      if (!(err instanceof InventoryError) || err.code !== "INVENTORY_INSUFFICIENT") throw err;
      missing.push(item);
    }
  }
  return missing;
}

/**
 * Return stock for cancelled confirmed booking items.
 * Called inside a prisma.$transaction.
 */
export async function returnBookingItems(
  tx: Prisma.TransactionClient,
  bookingId: string,
  moduleSlug: string,
  items: BookingItemSnapshot[],
  performedById: string
) {
  await lockSkus(tx, items.map((i) => i.skuId));

  for (const item of items) {
    await tx.inventoryTransaction.create({
      data: {
        skuId: item.skuId,
        type: "RETURN",
        quantity: item.quantity,
        bookingId,
        moduleSlug,
        performedById,
        note: `Возврат при отмене бронирования ${bookingId}`,
      },
    });

    // Return: add a compensating batch with returned quantity.
    const parts = await applyBatchDelta(tx, item.skuId, item.quantity);
    const { newStockQuantity } = await recalculateStock(tx, item.skuId);
    await recordStockMovements(tx, parts, {
      skuId: item.skuId,
      type: "RELEASE",
      balanceAfter: newStockQuantity,
      referenceType: "BOOKING",
      referenceId: bookingId,
      performedById,
      note: `Возврат при отмене бронирования ${bookingId}`,
    });
  }
}

// === ANALYTICS ===

export async function getAnalytics(
  dateFrom?: string,
  dateTo?: string
): Promise<InventoryAnalytics> {
  const dateFilter =
    dateFrom || dateTo
      ? { createdAt: moscowDayRange(dateFrom, dateTo) }
      : {};

  const [allSkus, salesTransactions] = await Promise.all([
    prisma.inventorySku.findMany({
      select: {
        id: true,
        name: true,
        stockQuantity: true,
        lowStockThreshold: true,
        isActive: true,
      },
    }),
    prisma.inventoryTransaction.findMany({
      where: { type: "SALE", isVoided: false, ...dateFilter },
      include: { sku: { select: { name: true, price: true } } },
    }),
  ]);

  const lowStockSkus = allSkus.filter(
    (s) => s.isActive && s.stockQuantity < s.lowStockThreshold
  );

  // Sales by module
  const salesByModule: Record<
    string,
    { totalItems: number; totalRevenue: number }
  > = {};

  // Top SKUs
  const skuSales: Record<
    string,
    { id: string; name: string; soldQuantity: number; revenue: number }
  > = {};

  for (const t of salesTransactions) {
    const modSlug = t.moduleSlug ?? "unknown";
    const price = Number(t.sku.price);
    const revenue = price * t.quantity;

    if (!salesByModule[modSlug]) {
      salesByModule[modSlug] = { totalItems: 0, totalRevenue: 0 };
    }
    salesByModule[modSlug].totalItems += t.quantity;
    salesByModule[modSlug].totalRevenue += revenue;

    if (!skuSales[t.skuId]) {
      skuSales[t.skuId] = {
        id: t.skuId,
        name: t.sku.name,
        soldQuantity: 0,
        revenue: 0,
      };
    }
    skuSales[t.skuId].soldQuantity += t.quantity;
    skuSales[t.skuId].revenue += revenue;
  }

  const topSkus = Object.values(skuSales)
    .sort((a, b) => b.soldQuantity - a.soldQuantity)
    .slice(0, 10)
    .map((s) => ({
      id: s.id,
      name: s.name,
      soldQuantity: s.soldQuantity,
      revenue: s.revenue.toFixed(2),
    }));

  const salesByModuleFormatted: Record<
    string,
    { totalItems: number; totalRevenue: string }
  > = {};
  for (const [key, val] of Object.entries(salesByModule)) {
    salesByModuleFormatted[key] = {
      totalItems: val.totalItems,
      totalRevenue: val.totalRevenue.toFixed(2),
    };
  }

  return {
    totalSkus: allSkus.length,
    lowStockSkus: lowStockSkus.map((s) => ({
      id: s.id,
      name: s.name,
      stockQuantity: s.stockQuantity,
      lowStockThreshold: s.lowStockThreshold,
    })),
    salesByModule: salesByModuleFormatted,
    topSkus,
    period: {
      from: dateFrom ?? "all",
      to: dateTo ?? "all",
    },
  };
}

// === HEALTH ===

export async function getHealth() {
  const [totalSkus, activeSkus, allActive] = await Promise.all([
    prisma.inventorySku.count(),
    prisma.inventorySku.count({ where: { isActive: true } }),
    prisma.inventorySku.findMany({
      where: { isActive: true },
      select: { stockQuantity: true, lowStockThreshold: true },
    }),
  ]);

  const lowStockCount = allActive.filter(
    (s) => s.stockQuantity < s.lowStockThreshold
  ).length;

  return { status: "ok" as const, totalSkus, activeSkus, lowStockCount };
}

// === SKU MERGE ===

/**
 * Merge duplicate SKUs: moves all stock, movements, receipts, write-offs and
 * audit counts from sourceId → targetId, then archives the source.
 * SUPERADMIN-only operation.
 */
export async function mergeSku(sourceId: string, targetId: string, performedById: string) {
  if (sourceId === targetId) {
    throw new InventoryError("MERGE_SAME", "Нельзя объединить товар с самим собой");
  }

  const [source, target] = await Promise.all([getSku(sourceId), getSku(targetId)]);
  if (!source) throw new InventoryError("SKU_NOT_FOUND", "Исходный товар не найден");
  if (!target) throw new InventoryError("SKU_NOT_FOUND", "Целевой товар не найден");

  // Idempotency: refuse to re-merge an already archived (or already merged) source.
  // Without this check, a repeated mergeSku would corrupt batch ownership for any
  // legitimate orphan batches re-attached after the first merge.
  if (!source.isActive) {
    throw new InventoryError(
      "SKU_ALREADY_ARCHIVED",
      "Товар уже объединён или архивирован"
    );
  }

  await prisma.$transaction(
    async (tx) => {
      await lockSkus(tx, [sourceId, targetId]);
      await tx.stockBatch.updateMany({ where: { skuId: sourceId }, data: { skuId: targetId } });
      await tx.stockReceiptItem.updateMany({ where: { skuId: sourceId }, data: { skuId: targetId } });
      await tx.stockMovement.updateMany({ where: { skuId: sourceId }, data: { skuId: targetId } });
      await tx.inventoryTransaction.updateMany({ where: { skuId: sourceId }, data: { skuId: targetId } });
      await tx.writeOff.updateMany({ where: { skuId: sourceId }, data: { skuId: targetId } });
      await tx.menuItem.updateMany({ where: { inventorySkuId: sourceId }, data: { inventorySkuId: targetId } });

      // InventoryAuditCount has @@unique([auditId, skuId]) — handle conflicts by summing counts.
      // Replaced per-row loop with three batch SQL statements to avoid transaction timeout
      // when source SKU has many audit counts (each loop iteration was 3 round-trips).
      // Step 1: sum conflicting rows (where target already has an entry in the same audit) into target.
      await tx.$executeRaw(Prisma.sql`
        UPDATE "InventoryAuditCount" AS t
        SET "actualQty"   = t."actualQty"   + s."actualQty",
            "expectedQty" = t."expectedQty" + s."expectedQty",
            "delta"       = (t."actualQty"   + s."actualQty") - (t."expectedQty" + s."expectedQty")
        FROM "InventoryAuditCount" AS s
        WHERE s."skuId"   = ${sourceId}
          AND t."skuId"   = ${targetId}
          AND s."auditId" = t."auditId"
      `);

      // Step 2: delete the now-merged source rows (those that had a conflicting target row).
      await tx.$executeRaw(Prisma.sql`
        DELETE FROM "InventoryAuditCount"
        WHERE "skuId" = ${sourceId}
          AND "auditId" IN (
            SELECT "auditId" FROM "InventoryAuditCount" WHERE "skuId" = ${targetId}
          )
      `);

      // Step 3: re-point remaining (non-conflicting) source rows to target.
      await tx.$executeRaw(Prisma.sql`
        UPDATE "InventoryAuditCount"
        SET "skuId" = ${targetId}
        WHERE "skuId" = ${sourceId}
      `);

      await recalculateStock(tx, targetId);

      await tx.inventorySku.update({
        where: { id: sourceId },
        // Партии ушли к целевому товару — у архивного остатка больше нет.
        data: {
          isActive: false,
          stockQuantity: 0,
          name: `[Объединён → ${target.name}] ${source.name}`,
        },
      });
    },
    { timeout: 30_000, maxWait: 5_000 }
  );

  const updatedTarget = await getSku(targetId);
  return {
    mergedSourceId: sourceId,
    targetId,
    targetName: target.name,
    newStockQuantity: Number(updatedTarget?.stockQuantity ?? 0),
    performedById,
  };
}

// === ERROR CLASS ===
// Re-exported for backward compatibility with callers that import from "./service".
export { InventoryError } from "./errors";
