import { prisma } from "@/lib/db";
import { toISODate } from "@/lib/format";
import { moscowDayRange } from "@/lib/moscow-day-range";
import type { Prisma, WriteOffReason } from "@prisma/client";
import type {
  CreateSupplierInput,
  UpdateSupplierInput,
  CreateStockReceiptInput,
  CreateWriteOffInput,
  CreateAuditInput,
  AuditCountInput,
  MovementFilter,
  FifoDeductResult,
  ExpiringBatchRow,
  EditDraftReceiptInput,
  CorrectReceiptInput,
  ReceiptHeaderInput,
} from "./types";
import { InventoryError } from "./service";
export { InventoryError } from "./service";
import {
  getBatchStock,
  lockSkus,
  applyBatchDelta,
  recalculateStock,
  recordStockMovements,
  takeFromBatches,
} from "./stock";
import { checkAndSendLowStockAlert } from "./alerts";
import {
  notifyModuleAdmins,
  notifyUser,
  buildReceiptCreatedMessage,
  buildReceiptConfirmedMessage,
  buildReceiptProblemMessage,
  buildReceiptCorrectedMessage,
} from "./notifications";

// ============================================================
// SUPPLIERS
// ============================================================

export async function listSuppliers(filter?: {
  search?: string;
  isActive?: boolean;
}) {
  return prisma.supplier.findMany({
    where: {
      ...(filter?.isActive !== undefined && { isActive: filter.isActive }),
      ...(filter?.search && {
        OR: [
          { name: { contains: filter.search, mode: "insensitive" } },
          { contactName: { contains: filter.search, mode: "insensitive" } },
        ],
      }),
    },
    orderBy: { name: "asc" },
  });
}

export async function getSupplier(id: string) {
  const supplier = await prisma.supplier.findUnique({
    where: { id },
    include: {
      receipts: {
        orderBy: { receivedAt: "desc" },
        take: 50,
        include: {
          items: {
            include: {
              sku: { select: { id: true, name: true, unit: true } },
            },
          },
        },
      },
    },
  });
  if (!supplier) throw new InventoryError("SUPPLIER_NOT_FOUND", "Поставщик не найден");
  return supplier;
}

export async function createSupplier(input: CreateSupplierInput) {
  return prisma.supplier.create({ data: input });
}

export async function updateSupplier(id: string, input: UpdateSupplierInput) {
  const existing = await prisma.supplier.findUnique({ where: { id } });
  if (!existing) throw new InventoryError("SUPPLIER_NOT_FOUND", "Поставщик не найден");
  return prisma.supplier.update({ where: { id }, data: input });
}

export async function deleteSupplier(id: string) {
  const existing = await prisma.supplier.findUnique({ where: { id } });
  if (!existing) throw new InventoryError("SUPPLIER_NOT_FOUND", "Поставщик не найден");

  // Soft-delete only
  return prisma.supplier.update({
    where: { id },
    data: { isActive: false },
    select: { id: true, isActive: true },
  });
}

// ============================================================
// STOCK RECEIPTS
// ============================================================

export async function createStockReceipt(
  input: CreateStockReceiptInput,
  performedById: string
) {
  const receivedAt = new Date(input.receivedAt);

  const receipt = await prisma.$transaction(async (tx) => {
    // 1. Validate all SKUs exist and are active
    for (const item of input.items) {
      const sku = await tx.inventorySku.findUnique({
        where: { id: item.skuId },
        select: { id: true, isActive: true },
      });
      if (!sku || !sku.isActive) {
        throw new InventoryError("SKU_NOT_FOUND", `Товар не найден: ${item.skuId}`);
      }
    }

    // 2. Create receipt document with DRAFT status — stock is NOT updated yet
    const created = await tx.stockReceipt.create({
      data: {
        supplierId: input.supplierId ?? null,
        invoiceNumber: input.invoiceNumber ?? null,
        receivedAt,
        notes: input.notes ?? null,
        performedById,
        moduleSlug: input.moduleSlug ?? null,
        status: "DRAFT",
      },
    });

    // 3. Create receipt items (no batches, no movements)
    for (const item of input.items) {
      await tx.stockReceiptItem.create({
        data: {
          receiptId: created.id,
          skuId: item.skuId,
          quantity: item.quantity,
          costPerUnit: item.costPerUnit ?? null,
          expiresAt: item.expiresAt ? new Date(item.expiresAt) : null,
        },
      });
    }

    return created;
  });

  return { receiptId: receipt.id, status: "DRAFT" as const };
}

/**
 * Сообщает администраторам о приходе, который ждёт подтверждения. Зовёт роут,
 * когда приход остался черновиком: подтверждённый сразу ничего не ждёт.
 */
export function notifyReceiptAwaitsConfirmation(receiptId: string) {
  setImmediate(async () => {
    try {
      const receipt = await prisma.stockReceipt.findUnique({
        where: { id: receiptId },
        include: { items: true },
      });
      if (!receipt) return;
      const performer = await prisma.user.findUnique({
        where: { id: receipt.performedById },
        select: { name: true },
      });
      const totalAmount = receipt.items
        .reduce((sum, i) => sum + Number(i.costPerUnit ?? 0) * i.quantity, 0)
        .toFixed(2);
      await notifyModuleAdmins(
        receipt.moduleSlug,
        buildReceiptCreatedMessage({
          managerName: performer?.name ?? "Менеджер",
          itemCount: receipt.items.length,
          totalAmount,
          receivedAt: receipt.receivedAt.toLocaleDateString("ru-RU"),
          receiptId,
        }),
        receiptId
      );
    } catch (err) {
      console.error("[notifyReceiptAwaitsConfirmation] Notification failed:", err);
    }
  });
}

/** Держит строку прихода до конца транзакции: правка, коррекция и удаление идут по очереди. */
async function lockReceipt(tx: Prisma.TransactionClient, receiptId: string) {
  await tx.$queryRaw`SELECT id FROM "StockReceipt" WHERE id = ${receiptId} FOR UPDATE`;
}

/**
 * Confirm a receipt (DRAFT or PROBLEM → CONFIRMED).
 * Only ADMIN or SUPERADMIN. Updates stock balances.
 */
export async function confirmReceipt(receiptId: string, confirmedById: string) {
  const result = await prisma.$transaction(async (tx) => {
    const receipt = await tx.stockReceipt.findUnique({
      where: { id: receiptId },
      include: { items: true },
    });
    if (!receipt) throw new InventoryError("RECEIPT_NOT_FOUND", "Приход не найден");

    // Статус меняется условным UPDATE: из двух одновременных подтверждений
    // товар на склад ставит только одно. confirmedAt = товар уже учтён.
    const batchIds: string[] = [];
    const claimed = await tx.stockReceipt.updateMany({
      where: { id: receiptId, status: { in: ["DRAFT", "PROBLEM"] }, confirmedAt: null },
      data: { status: "CONFIRMED", confirmedById, confirmedAt: new Date() },
    });
    if (claimed.count === 0) {
      // О проблеме сообщили уже после подтверждения: снимаем отметку, а товар
      // второй раз не приходуем.
      const resolved = await tx.stockReceipt.updateMany({
        where: { id: receiptId, status: "PROBLEM", confirmedAt: { not: null } },
        data: { status: "CONFIRMED" },
      });
      if (resolved.count === 0) {
        throw new InventoryError(
          "INVALID_STATUS",
          "Приход можно подтвердить только в статусе DRAFT или PROBLEM"
        );
      }
      return { receiptId, status: "CONFIRMED" as const, batchIds, receipt };
    }

    // Позиции читаем после захвата статуса: черновик могли править в этот момент.
    const items = await tx.stockReceiptItem.findMany({ where: { receiptId } });
    await lockSkus(tx, items.map((i) => i.skuId));

    for (const item of items) {
      // Create stock batch
      const batch = await tx.stockBatch.create({
        data: {
          skuId: item.skuId,
          receiptItemId: item.id,
          initialQty: item.quantity,
          remainingQty: item.quantity,
          costPerUnit: item.costPerUnit ?? null,
          receiptDate: receipt.receivedAt,
          expiresAt: item.expiresAt ?? null,
        },
      });
      batchIds.push(batch.id);

      // Link batch to receipt item
      await tx.stockReceiptItem.update({
        where: { id: item.id },
        data: { batchId: batch.id },
      });

      // Update aggregate stock
      const updatedSku = await tx.inventorySku.update({
        where: { id: item.skuId },
        data: { stockQuantity: { increment: item.quantity } },
        select: { stockQuantity: true },
      });

      // Record movement
      await tx.stockMovement.create({
        data: {
          skuId: item.skuId,
          batchId: batch.id,
          type: "RECEIPT",
          delta: item.quantity,
          balanceAfter: updatedSku.stockQuantity,
          referenceType: "RECEIPT",
          referenceId: receipt.id,
          performedById: confirmedById,
          note: `Приход подтверждён — накладная ${receipt.invoiceNumber ?? receipt.id}`,
        },
      });
    }

    return { receiptId, status: "CONFIRMED" as const, batchIds, receipt };
  });

  // Post-transaction: notify author and auto-enable menu items
  setImmediate(async () => {
    try {
      const confirmer = await prisma.user.findUnique({
        where: { id: confirmedById },
        select: { name: true },
      });
      await notifyUser(
        result.receipt.performedById,
        result.receipt.moduleSlug ?? "cafe",
        buildReceiptConfirmedMessage({
          adminName: confirmer?.name ?? "ADMIN",
          receivedAt: result.receipt.receivedAt.toLocaleDateString("ru-RU"),
        }),
        receiptId
      );
      for (const item of result.receipt.items) {
        await autoEnableMenuItems(item.skuId);
      }
    } catch (err) {
      console.error("[confirmReceipt] Post-tx action failed:", err);
    }
  });

  return { receiptId: result.receiptId, status: result.status, batchIds: result.batchIds };
}

/**
 * Flag a problem on a receipt (DRAFT or CONFIRMED → PROBLEM).
 */
export async function flagProblem(
  receiptId: string,
  problemNote: string,
  reportedById: string
) {
  const receipt = await prisma.stockReceipt.findUnique({
    where: { id: receiptId },
    include: { items: true },
  });
  if (!receipt) throw new InventoryError("RECEIPT_NOT_FOUND", "Приход не найден");
  if (receipt.status !== "DRAFT" && receipt.status !== "CONFIRMED") {
    throw new InventoryError(
      "INVALID_STATUS",
      "Можно сообщить о проблеме только для DRAFT или CONFIRMED приходов"
    );
  }

  const flagged = await prisma.stockReceipt.updateMany({
    where: { id: receiptId, status: { in: ["DRAFT", "CONFIRMED"] } },
    data: {
      status: "PROBLEM",
      problemNote,
      problemReportedAt: new Date(),
      problemReportedById: reportedById,
    },
  });
  if (flagged.count === 0) {
    throw new InventoryError("INVALID_STATUS", "Статус прихода уже изменился, обновите страницу");
  }

  // Notify module admins
  setImmediate(async () => {
    try {
      const reporter = await prisma.user.findUnique({
        where: { id: reportedById },
        select: { name: true },
      });
      await notifyModuleAdmins(
        receipt.moduleSlug,
        buildReceiptProblemMessage({
          managerName: reporter?.name ?? "Менеджер",
          receivedAt: receipt.receivedAt.toLocaleDateString("ru-RU"),
          problemNote,
        }),
        receiptId
      );
    } catch (err) {
      console.error("[flagProblem] Notification failed:", err);
    }
  });

  return { receiptId, status: "PROBLEM" as const };
}

function receiptHeaderData(input: ReceiptHeaderInput) {
  return {
    ...(input.supplierId !== undefined && { supplierId: input.supplierId }),
    ...(input.invoiceNumber !== undefined && { invoiceNumber: input.invoiceNumber }),
    ...(input.receivedAt && { receivedAt: new Date(input.receivedAt) }),
    ...(input.notes !== undefined && { notes: input.notes }),
  };
}

/**
 * Edit a receipt in DRAFT or PROBLEM status.
 * Does NOT change status; does NOT touch stock balances.
 */
export async function editDraftReceipt(
  receiptId: string,
  input: EditDraftReceiptInput,
  editedById: string
) {
  const receipt = await prisma.stockReceipt.findUnique({
    where: { id: receiptId },
    include: { items: true },
  });
  if (!receipt) throw new InventoryError("RECEIPT_NOT_FOUND", "Приход не найден");
  if (receipt.status !== "DRAFT" && receipt.status !== "PROBLEM") {
    throw new InventoryError(
      "INVALID_STATUS",
      "Редактировать напрямую можно только приходы в статусе DRAFT или PROBLEM"
    );
  }

  await prisma.$transaction(async (tx) => {
    // Пока открыта форма, приход могли подтвердить: правка его позиций в обход
    // коррекции разошлась бы с тем, что уже учтено на складе.
    await lockReceipt(tx, receiptId);
    const current = await tx.stockReceipt.findUnique({
      where: { id: receiptId },
      select: { status: true, confirmedAt: true },
    });
    if (current?.confirmedAt || (current?.status !== "DRAFT" && current?.status !== "PROBLEM")) {
      throw new InventoryError(
        "INVALID_STATUS",
        "Приход уже учтён на складе — исправьте его через коррекцию"
      );
    }

    // Update header fields
    await tx.stockReceipt.update({
      where: { id: receiptId },
      data: receiptHeaderData(input),
    });

    // Replace items if provided
    if (input.items) {
      for (const item of input.items) {
        const sku = await tx.inventorySku.findUnique({
          where: { id: item.skuId },
          select: { id: true, isActive: true },
        });
        if (!sku || !sku.isActive) {
          throw new InventoryError("SKU_NOT_FOUND", `Товар не найден: ${item.skuId}`);
        }
      }
      await tx.stockReceiptItem.deleteMany({ where: { receiptId } });
      for (const item of input.items) {
        await tx.stockReceiptItem.create({
          data: {
            receiptId,
            skuId: item.skuId,
            quantity: item.quantity,
            costPerUnit: item.costPerUnit ?? null,
            expiresAt: item.expiresAt ? new Date(item.expiresAt) : null,
          },
        });
      }
    }
  });

  void editedById; // logged by route handler
  return { receiptId, status: receipt.status };
}

/**
 * Correct a CONFIRMED (or CORRECTED) receipt.
 * Creates compensating StockMovements and a StockReceiptCorrection snapshot.
 */
export async function correctReceipt(
  receiptId: string,
  input: CorrectReceiptInput,
  correctedById: string
) {
  const result = await prisma.$transaction(async (tx) => {
    await lockReceipt(tx, receiptId);
    const receipt = await tx.stockReceipt.findUnique({
      where: { id: receiptId },
      include: { items: true },
    });
    if (!receipt) throw new InventoryError("RECEIPT_NOT_FOUND", "Приход не найден");
    // PROBLEM после подтверждения тоже исправляется здесь: товар уже на складе.
    const posted =
      receipt.status === "CONFIRMED" ||
      receipt.status === "CORRECTED" ||
      (receipt.status === "PROBLEM" && receipt.confirmedAt !== null);
    if (!posted) {
      throw new InventoryError(
        "INVALID_STATUS",
        "Коррекция возможна только для подтверждённых приходов (CONFIRMED или CORRECTED)"
      );
    }
    if (!input.correctionReason) {
      throw new InventoryError(
        "CORRECTION_REASON_REQUIRED",
        "Для коррекции подтверждённого прихода укажите причину"
      );
    }

    // Snapshot before
    const itemsBefore = receipt.items.map((i) => ({
      skuId: i.skuId,
      quantity: i.quantity,
      costPerUnit: i.costPerUnit ? Number(i.costPerUnit) : null,
      expiresAt: i.expiresAt?.toISOString() ?? null,
    }));

    // Validate new items
    for (const item of input.items) {
      const sku = await tx.inventorySku.findUnique({
        where: { id: item.skuId },
        select: { id: true, isActive: true },
      });
      if (!sku || !sku.isActive) {
        throw new InventoryError("SKU_NOT_FOUND", `Товар не найден: ${item.skuId}`);
      }
    }

    // Compute deltas per SKU
    const oldQtyMap = new Map<string, number>();
    for (const i of receipt.items) oldQtyMap.set(i.skuId, (oldQtyMap.get(i.skuId) ?? 0) + i.quantity);

    const newQtyMap = new Map<string, number>();
    for (const i of input.items) newQtyMap.set(i.skuId, (newQtyMap.get(i.skuId) ?? 0) + i.quantity);

    const allSkuIds = new Set([...oldQtyMap.keys(), ...newQtyMap.keys()]);
    await lockSkus(tx, [...allSkuIds]);
    const receiptDate = input.receivedAt ? new Date(input.receivedAt) : receipt.receivedAt;
    const ownBatchIds = await findReceiptBatchIds(tx, receiptId);
    const addedBatchBySku = new Map<string, string>();

    // Create the correction record first (for referenceId)
    const itemsAfter = input.items.map((i) => ({
      skuId: i.skuId,
      quantity: i.quantity,
      costPerUnit: i.costPerUnit ?? null,
      expiresAt: i.expiresAt ?? null,
    }));

    const correction = await tx.stockReceiptCorrection.create({
      data: {
        receiptId,
        correctedById,
        reason: input.correctionReason,
        itemsBefore,
        itemsAfter,
      },
    });

    // Apply deltas
    for (const skuId of allSkuIds) {
      const oldQty = oldQtyMap.get(skuId) ?? 0;
      const newQty = newQtyMap.get(skuId) ?? 0;
      const delta = newQty - oldQty;
      if (delta === 0) continue;

      if (delta > 0) {
        // Add a new batch
        const source = input.items.find((i) => i.skuId === skuId);
        const batch = await tx.stockBatch.create({
          data: {
            skuId,
            initialQty: delta,
            remainingQty: delta,
            costPerUnit: source?.costPerUnit ?? null,
            receiptDate,
            expiresAt: source?.expiresAt ? new Date(source.expiresAt) : null,
          },
        });
        addedBatchBySku.set(skuId, batch.id);
        const updatedSku = await tx.inventorySku.update({
          where: { id: skuId },
          data: { stockQuantity: { increment: delta } },
          select: { stockQuantity: true },
        });
        await tx.stockMovement.create({
          data: {
            skuId,
            batchId: batch.id,
            type: "MANUAL_CORRECTION",
            delta,
            balanceAfter: updatedSku.stockQuantity,
            referenceType: "CORRECTION",
            referenceId: correction.id,
            performedById: correctedById,
            note: `Коррекция прихода: +${delta}`,
          },
        });
      } else {
        // Товар не приезжал — убираем его из партий этого же прихода, и только
        // проданную часть добираем из остальных.
        const absQty = Math.abs(delta);
        const taken = await takeFromBatches(tx, skuId, absQty, ownBatchIds);
        const totalTaken = taken.reduce((s, t) => s + t.quantity, 0);
        if (totalTaken < absQty) {
          const sku = await tx.inventorySku.findUnique({ where: { id: skuId }, select: { name: true } });
          throw new InventoryError(
            "INVENTORY_INSUFFICIENT",
            `Недостаточно товара "${sku?.name ?? skuId}" для коррекции: доступно ${totalTaken}`
          );
        }
        const updatedSku = await tx.inventorySku.update({
          where: { id: skuId },
          data: { stockQuantity: { decrement: absQty } },
          select: { stockQuantity: true },
        });
        await tx.stockMovement.create({
          data: {
            skuId,
            type: "MANUAL_CORRECTION",
            delta,
            balanceAfter: updatedSku.stockQuantity,
            referenceType: "CORRECTION",
            referenceId: correction.id,
            performedById: correctedById,
            note: `Коррекция прихода: ${delta}`,
          },
        });
      }
    }

    // Replace receipt items. Связь с партией переносим: по ней приход потом удаляют.
    const oldItems = [...receipt.items];
    await tx.stockReceiptItem.deleteMany({ where: { receiptId } });
    for (const item of input.items) {
      const oldIndex = oldItems.findIndex((i) => i.skuId === item.skuId);
      const old = oldIndex === -1 ? undefined : oldItems.splice(oldIndex, 1)[0];
      await tx.stockReceiptItem.create({
        data: {
          receiptId,
          skuId: item.skuId,
          quantity: item.quantity,
          costPerUnit: item.costPerUnit ?? null,
          expiresAt: item.expiresAt ? new Date(item.expiresAt) : null,
          batchId: old?.batchId ?? addedBatchBySku.get(item.skuId) ?? null,
        },
      });
      if (old?.batchId && item.costPerUnit !== undefined) {
        await tx.stockBatch.update({
          where: { id: old.batchId },
          data: { costPerUnit: item.costPerUnit },
        });
      }
    }

    // Update receipt header and status
    await tx.stockReceipt.update({
      where: { id: receiptId },
      data: {
        ...receiptHeaderData(input),
        status: "CORRECTED",
        correctedById,
        correctedAt: new Date(),
      },
    });

    return { correctionId: correction.id, receipt };
  });

  // Post-transaction: notify author
  setImmediate(async () => {
    try {
      const corrector = await prisma.user.findUnique({
        where: { id: correctedById },
        select: { name: true },
      });
      await notifyUser(
        result.receipt.performedById,
        result.receipt.moduleSlug ?? "cafe",
        buildReceiptCorrectedMessage({
          adminName: corrector?.name ?? "ADMIN",
          receivedAt: result.receipt.receivedAt.toLocaleDateString("ru-RU"),
        }),
        receiptId
      );
      // Auto-enable/disable menu items for affected SKUs
      for (const item of input.items) {
        await autoEnableMenuItems(item.skuId);
      }
    } catch (err) {
      console.error("[correctReceipt] Post-tx action failed:", err);
    }
  });

  return { receiptId, status: "CORRECTED" as const, correctionId: result.correctionId };
}

/**
 * Партии, заведённые приходом: при подтверждении и при коррекциях с прибавкой.
 * Ищем и по журналу: у приходов, исправленных раньше, связь позиции с партией
 * потеряна.
 */
async function findReceiptBatchIds(
  tx: Prisma.TransactionClient,
  receiptId: string
): Promise<string[]> {
  const [items, corrections] = await Promise.all([
    tx.stockReceiptItem.findMany({ where: { receiptId }, select: { batchId: true } }),
    tx.stockReceiptCorrection.findMany({ where: { receiptId }, select: { id: true } }),
  ]);
  const movements = await tx.stockMovement.findMany({
    where: {
      delta: { gt: 0 },
      batchId: { not: null },
      OR: [
        { referenceType: "RECEIPT", referenceId: receiptId },
        { referenceType: "CORRECTION", referenceId: { in: corrections.map((c) => c.id) } },
      ],
    },
    select: { batchId: true },
  });
  return [
    ...new Set([...items, ...movements].map((r) => r.batchId).filter((id): id is string => id !== null)),
  ];
}

/**
 * Удаляет приход вместе с его партиями и возвращает снимок для DeletionLog.
 * Журнал движений остаётся: в него пишется обратная запись.
 */
export async function deleteStockReceipt(receiptId: string, performedById: string) {
  return prisma.$transaction(async (tx) => {
    await lockReceipt(tx, receiptId);
    const receipt = await tx.stockReceipt.findUnique({
      where: { id: receiptId },
      include: { items: true, corrections: true },
    });
    if (!receipt) throw new InventoryError("RECEIPT_NOT_FOUND", "Приход не найден");
    const { items, corrections } = receipt;

    const batchIds = await findReceiptBatchIds(tx, receiptId);
    // Товары — по партиям, а не по позициям: позицию могли убрать коррекцией, а
    // партия осталась. У неподтверждённого черновика партий нет, склад не трогаем.
    const ownBatches = await tx.stockBatch.findMany({
      where: { id: { in: batchIds } },
      select: { skuId: true },
    });
    const skuIds = [...new Set(ownBatches.map((b) => b.skuId))];
    await lockSkus(tx, skuIds);
    const batches = await tx.stockBatch.findMany({
      where: { id: { in: batchIds } },
      select: { skuId: true, remainingQty: true },
    });

    // Null out StockMovement.batchId FK before deleting batches (NO ACTION default).
    await tx.stockMovement.updateMany({
      where: { batchId: { in: batchIds } },
      data: { batchId: null },
    });
    await tx.stockBatch.deleteMany({ where: { id: { in: batchIds } } });
    await tx.stockReceiptItem.deleteMany({ where: { receiptId } });
    await tx.stockReceiptCorrection.deleteMany({ where: { receiptId } });
    await tx.stockReceipt.delete({ where: { id: receiptId } });

    for (const skuId of skuIds) {
      const { newStockQuantity } = await recalculateStock(tx, skuId);
      const removed = batches
        .filter((b) => b.skuId === skuId)
        .reduce((sum, b) => sum + b.remainingQty, 0);
      if (removed === 0) continue;
      await recordStockMovements(tx, [{ batchId: null, delta: -removed }], {
        skuId,
        type: "MANUAL_CORRECTION",
        balanceAfter: newStockQuantity,
        referenceType: "RECEIPT",
        referenceId: receiptId,
        performedById,
        note: `Приход удалён — накладная ${receipt.invoiceNumber ?? receiptId}`,
      });
    }

    return { receipt, items, corrections };
  });
}

/**
 * List receipts pending confirmation (DRAFT or PROBLEM status).
 */
export async function listPendingReceipts(filter: {
  moduleSlug?: string;
  modulesSlugs?: string[];
}) {
  const now = new Date();

  const receipts = await prisma.stockReceipt.findMany({
    where: {
      status: { in: ["DRAFT", "PROBLEM"] },
      ...(filter.moduleSlug && { moduleSlug: filter.moduleSlug }),
      ...(filter.modulesSlugs && { moduleSlug: { in: filter.modulesSlugs } }),
    },
    include: {
      items: true,
      supplier: { select: { id: true, name: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  return receipts.map((r) => {
    const msWaiting = now.getTime() - r.createdAt.getTime();
    const daysPending = Math.floor(msWaiting / (1000 * 60 * 60 * 24));
    const totalAmount = r.items.reduce(
      (s, i) => s + (i.costPerUnit ? Number(i.costPerUnit) * i.quantity : 0),
      0
    );
    return {
      id: r.id,
      status: r.status,
      moduleSlug: r.moduleSlug,
      performedById: r.performedById,
      receivedAt: r.receivedAt.toISOString(),
      createdAt: r.createdAt.toISOString(),
      daysPending,
      itemCount: r.items.length,
      totalAmount: totalAmount.toFixed(2),
      problemNote: r.problemNote ?? null,
      supplier: r.supplier,
    };
  });
}

/**
 * Get correction history for a receipt.
 */
export async function getReceiptCorrections(receiptId: string) {
  const receipt = await prisma.stockReceipt.findUnique({ where: { id: receiptId } });
  if (!receipt) throw new InventoryError("RECEIPT_NOT_FOUND", "Приход не найден");

  const corrections = await prisma.stockReceiptCorrection.findMany({
    where: { receiptId },
    orderBy: { createdAt: "asc" },
  });

  const correctorIds = [...new Set(corrections.map((c) => c.correctedById))];
  const correctors = await prisma.user.findMany({
    where: { id: { in: correctorIds } },
    select: { id: true, name: true },
  });
  const correctorMap = new Map(correctors.map((u) => [u.id, u.name]));

  return corrections.map((c) => ({
    id: c.id,
    correctedById: c.correctedById,
    correctedByName: correctorMap.get(c.correctedById) ?? null,
    reason: c.reason ?? null,
    itemsBefore: c.itemsBefore,
    itemsAfter: c.itemsAfter,
    createdAt: c.createdAt.toISOString(),
  }));
}

export async function listReceipts(filter: {
  supplierId?: string;
  skuId?: string;
  status?: "DRAFT" | "CONFIRMED" | "PROBLEM" | "CORRECTED";
  moduleSlug?: string;
  moduleSlugs?: string[];
  performedById?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  perPage?: number;
}) {
  const page = filter.page ?? 1;
  const perPage = filter.perPage ?? 50;

  const where: Prisma.StockReceiptWhereInput = {
    ...(filter.supplierId && { supplierId: filter.supplierId }),
    ...(filter.skuId && { items: { some: { skuId: filter.skuId } } }),
    ...(filter.status && { status: filter.status }),
    ...(filter.moduleSlug && { moduleSlug: filter.moduleSlug }),
    ...(filter.moduleSlugs && { moduleSlug: { in: filter.moduleSlugs } }),
    ...(filter.performedById && { performedById: filter.performedById }),
    ...((filter.dateFrom || filter.dateTo) && {
      receivedAt: {
        ...(filter.dateFrom && { gte: new Date(filter.dateFrom) }),
        ...(filter.dateTo && { lte: new Date(`${filter.dateTo}T23:59:59.999Z`) }),
      },
    }),
  };

  const [receipts, total] = await Promise.all([
    prisma.stockReceipt.findMany({
      where,
      include: {
        supplier: { select: { id: true, name: true } },
        items: {
          include: { sku: { select: { id: true, name: true, unit: true } } },
        },
      },
      orderBy: { receivedAt: "desc" },
      skip: (page - 1) * perPage,
      take: perPage,
    }),
    prisma.stockReceipt.count({ where }),
  ]);

  return { receipts, total, page, perPage };
}

export async function getReceipt(id: string) {
  const receipt = await prisma.stockReceipt.findUnique({
    where: { id },
    include: {
      supplier: { select: { id: true, name: true } },
      items: {
        include: { sku: { select: { id: true, name: true, unit: true } } },
      },
      corrections: {
        orderBy: { createdAt: "asc" },
      },
    },
  });
  if (!receipt) throw new InventoryError("RECEIPT_NOT_FOUND", "Приход не найден");
  const performedBy = await prisma.user.findUnique({
    where: { id: receipt.performedById },
    select: { id: true, name: true },
  });
  return { ...receipt, performedBy };
}

// ============================================================
// FIFO DEDUCTION ENGINE
// ============================================================

/**
 * Deducts stock from the oldest batches first (FIFO by expiresAt, then receiptDate).
 * Uses pessimistic locking via raw query to prevent race conditions.
 * Must be called inside a Prisma transaction.
 */
export async function deductStockFifo(
  tx: Prisma.TransactionClient,
  skuId: string,
  quantity: number,
  referenceType: "BOOKING" | "ORDER" | "MANUAL",
  referenceId: string | null,
  performedById: string,
  note?: string
): Promise<FifoDeductResult> {
  await lockSkus(tx, [skuId]);
  // Lock rows for update to prevent concurrent deductions
  const batches = await tx.$queryRaw<Array<{
    id: string;
    remainingQty: number;
  }>>`
    SELECT id, "remainingQty"
    FROM "StockBatch"
    WHERE "skuId" = ${skuId}
      AND "isExhausted" = false
      AND "remainingQty" > 0
    ORDER BY "expiresAt" ASC NULLS LAST, "receiptDate" ASC
    FOR UPDATE
  `;

  const totalAvailable = batches.reduce((sum, b) => sum + b.remainingQty, 0);
  if (totalAvailable < quantity) {
    const sku = await tx.inventorySku.findUnique({
      where: { id: skuId },
      select: { name: true },
    });
    throw new InventoryError(
      "INVENTORY_INSUFFICIENT",
      `Недостаточно товара "${sku?.name ?? skuId}": доступно ${totalAvailable}, запрошено ${quantity}`
    );
  }

  let remaining = quantity;
  let batchesAffected = 0;

  for (const batch of batches) {
    if (remaining <= 0) break;

    const take = Math.min(batch.remainingQty, remaining);
    const newRemainingQty = batch.remainingQty - take;

    await tx.stockBatch.update({
      where: { id: batch.id },
      data: {
        remainingQty: newRemainingQty,
        isExhausted: newRemainingQty === 0,
      },
    });

    remaining -= take;
    batchesAffected++;
  }

  // Update aggregate once
  const updatedSku = await tx.inventorySku.update({
    where: { id: skuId },
    data: { stockQuantity: { decrement: quantity } },
    select: { stockQuantity: true },
  });

  // Record one movement per batch, each with a correct running balance
  const recordedMovementIds: string[] = [];
  remaining = quantity;
  let runningBalance = updatedSku.stockQuantity + quantity; // start from pre-deduction balance

  for (const batch of batches) {
    if (remaining <= 0) break;
    const take = Math.min(batch.remainingQty, remaining);
    remaining -= take;
    runningBalance -= take; // track balance after each batch deduction

    const movement = await tx.stockMovement.create({
      data: {
        skuId,
        batchId: batch.id,
        type: "SALE",
        delta: -take,
        balanceAfter: runningBalance,
        referenceType,
        referenceId,
        performedById,
        note: note ?? null,
      },
    });
    recordedMovementIds.push(movement.id);
  }

  return {
    movementIds: recordedMovementIds,
    newStockQuantity: updatedSku.stockQuantity,
    batchesAffected,
  };
}

// ============================================================
// WRITE-OFFS
// ============================================================

export async function createWriteOff(
  input: CreateWriteOffInput,
  performedById: string
) {
  const result = await prisma.$transaction(async (tx) => {
    await lockSkus(tx, [input.skuId]);
    const sku = await tx.inventorySku.findUnique({
      where: { id: input.skuId },
      select: { id: true, name: true, isActive: true, stockQuantity: true },
    });
    if (!sku) throw new InventoryError("SKU_NOT_FOUND", "Товар не найден");

    if (input.batchId) {
      // Specific batch write-off
      const batch = await tx.stockBatch.findUnique({
        where: { id: input.batchId },
        select: { id: true, skuId: true, remainingQty: true },
      });
      if (!batch || batch.skuId !== input.skuId) {
        throw new InventoryError("BATCH_NOT_FOUND", "Партия не найдена");
      }
      if (batch.remainingQty < input.quantity) {
        throw new InventoryError(
          "INVENTORY_INSUFFICIENT",
          `Недостаточно в партии: доступно ${batch.remainingQty}`
        );
      }

      const newRemainingQty = batch.remainingQty - input.quantity;
      await tx.stockBatch.update({
        where: { id: input.batchId },
        data: {
          remainingQty: newRemainingQty,
          isExhausted: newRemainingQty === 0,
        },
      });
    } else {
      // FIFO write-off across batches
      const batches = await tx.$queryRaw<Array<{ id: string; remainingQty: number }>>`
        SELECT id, "remainingQty"
        FROM "StockBatch"
        WHERE "skuId" = ${input.skuId}
          AND "isExhausted" = false
          AND "remainingQty" > 0
        ORDER BY "expiresAt" ASC NULLS LAST, "receiptDate" ASC
        FOR UPDATE
      `;

      const totalAvailable = batches.reduce((sum, b) => sum + b.remainingQty, 0);
      if (totalAvailable < input.quantity) {
        throw new InventoryError(
          "INVENTORY_INSUFFICIENT",
          `Недостаточно товара для списания: доступно ${totalAvailable}`
        );
      }

      let remaining = input.quantity;
      for (const batch of batches) {
        if (remaining <= 0) break;
        const take = Math.min(batch.remainingQty, remaining);
        const newQty = batch.remainingQty - take;
        await tx.stockBatch.update({
          where: { id: batch.id },
          data: { remainingQty: newQty, isExhausted: newQty === 0 },
        });
        remaining -= take;
      }
    }

    // Create write-off record
    const writeOff = await tx.writeOff.create({
      data: {
        skuId: input.skuId,
        batchId: input.batchId ?? null,
        quantity: input.quantity,
        reason: input.reason,
        note: input.note ?? null,
        performedById,
      },
    });

    // Update aggregate
    const updatedSku = await tx.inventorySku.update({
      where: { id: input.skuId },
      data: { stockQuantity: { decrement: input.quantity } },
      select: { stockQuantity: true },
    });

    // Record movement
    await tx.stockMovement.create({
      data: {
        skuId: input.skuId,
        batchId: input.batchId ?? null,
        type: "WRITE_OFF",
        delta: -input.quantity,
        balanceAfter: updatedSku.stockQuantity,
        referenceType: "WRITE_OFF",
        referenceId: writeOff.id,
        performedById,
        note: `Списание: ${WRITE_OFF_REASON_LABELS[input.reason]}${input.note ? ` — ${input.note}` : ""}`,
      },
    });

    return { writeOffId: writeOff.id, newStockQuantity: updatedSku.stockQuantity };
  });

  // Post-transaction: auto-disable menu items if stock hits 0, send low-stock alert
  setImmediate(async () => {
    await autoDisableMenuItems(input.skuId);
    await checkAndSendLowStockAlert(input.skuId);
  });

  return result;
}

export async function createBatchWriteOff(
  items: CreateWriteOffInput[],
  performedById: string
) {
  // All items in one atomic transaction — if any item fails, nothing is committed
  const results = await prisma.$transaction(async (tx) => {
    await lockSkus(tx, items.map((i) => i.skuId));
    const results = [];

    for (const item of items) {
      const sku = await tx.inventorySku.findUnique({
        where: { id: item.skuId },
        select: { id: true, name: true, isActive: true },
      });
      if (!sku) throw new InventoryError("SKU_NOT_FOUND", `Товар не найден: ${item.skuId}`);

      if (item.batchId) {
        const batch = await tx.stockBatch.findUnique({
          where: { id: item.batchId },
          select: { id: true, skuId: true, remainingQty: true },
        });
        if (!batch || batch.skuId !== item.skuId) {
          throw new InventoryError("BATCH_NOT_FOUND", "Партия не найдена");
        }
        if (batch.remainingQty < item.quantity) {
          throw new InventoryError(
            "INVENTORY_INSUFFICIENT",
            `Недостаточно в партии: доступно ${batch.remainingQty}`
          );
        }
        const newQty = batch.remainingQty - item.quantity;
        await tx.stockBatch.update({
          where: { id: item.batchId },
          data: { remainingQty: newQty, isExhausted: newQty === 0 },
        });
      } else {
        const batches = await tx.$queryRaw<Array<{ id: string; remainingQty: number }>>`
          SELECT id, "remainingQty"
          FROM "StockBatch"
          WHERE "skuId" = ${item.skuId}
            AND "isExhausted" = false
            AND "remainingQty" > 0
          ORDER BY "expiresAt" ASC NULLS LAST, "receiptDate" ASC
          FOR UPDATE
        `;
        const totalAvailable = batches.reduce((sum, b) => sum + b.remainingQty, 0);
        if (totalAvailable < item.quantity) {
          throw new InventoryError(
            "INVENTORY_INSUFFICIENT",
            `Недостаточно товара для списания "${sku.name}": доступно ${totalAvailable}`
          );
        }
        let remaining = item.quantity;
        for (const batch of batches) {
          if (remaining <= 0) break;
          const take = Math.min(batch.remainingQty, remaining);
          const newQty = batch.remainingQty - take;
          await tx.stockBatch.update({
            where: { id: batch.id },
            data: { remainingQty: newQty, isExhausted: newQty === 0 },
          });
          remaining -= take;
        }
      }

      const writeOff = await tx.writeOff.create({
        data: {
          skuId: item.skuId,
          batchId: item.batchId ?? null,
          quantity: item.quantity,
          reason: item.reason,
          note: item.note ?? null,
          performedById,
        },
      });

      const updatedSku = await tx.inventorySku.update({
        where: { id: item.skuId },
        data: { stockQuantity: { decrement: item.quantity } },
        select: { stockQuantity: true },
      });

      await tx.stockMovement.create({
        data: {
          skuId: item.skuId,
          batchId: item.batchId ?? null,
          type: "WRITE_OFF",
          delta: -item.quantity,
          balanceAfter: updatedSku.stockQuantity,
          referenceType: "WRITE_OFF",
          referenceId: writeOff.id,
          performedById,
          note: `Списание (пакетное): ${WRITE_OFF_REASON_LABELS[item.reason]}`,
        },
      });

      results.push({ writeOffId: writeOff.id, newStockQuantity: updatedSku.stockQuantity });
    }

    return results;
  });

  // То же, что и после одиночного списания.
  setImmediate(async () => {
    for (const skuId of new Set(items.map((i) => i.skuId))) {
      await autoDisableMenuItems(skuId);
      await checkAndSendLowStockAlert(skuId);
    }
  });

  return results;
}

/**
 * Сегодняшняя дата в Москве полуночью UTC — так же хранится `expiresAt`.
 * «Годен до 24-го» значит, что 24-е ещё в сроке.
 */
function todayAsStoredDate(): Date {
  return new Date(`${toISODate(new Date())}T00:00:00.000Z`);
}

export async function writeOffExpiredBatches(performedById: string) {
  const now = todayAsStoredDate();
  const expiredBatches = await prisma.stockBatch.findMany({
    where: {
      expiresAt: { lt: now },
      isExhausted: false,
      remainingQty: { gt: 0 },
    },
    include: { sku: { select: { id: true, name: true } } },
  });

  const results = [];
  for (const batch of expiredBatches) {
    const result = await createWriteOff(
      {
        skuId: batch.skuId,
        quantity: batch.remainingQty,
        reason: "EXPIRED" as WriteOffReason,
        batchId: batch.id,
        note: `Срок годности истёк ${batch.expiresAt?.toLocaleDateString("ru-RU")}`,
      },
      performedById
    );
    results.push({ batchId: batch.id, skuName: batch.sku.name, ...result });
  }

  return results;
}

export async function listWriteOffs(filter: {
  skuId?: string;
  reason?: WriteOffReason;
  performedById?: string;
  dateFrom?: string;
  dateTo?: string;
  page?: number;
  perPage?: number;
}) {
  const page = filter.page ?? 1;
  const perPage = filter.perPage ?? 50;

  const where: Prisma.WriteOffWhereInput = {
    ...(filter.skuId && { skuId: filter.skuId }),
    ...(filter.reason && { reason: filter.reason }),
    ...(filter.performedById && { performedById: filter.performedById }),
    ...((filter.dateFrom || filter.dateTo) && {
      createdAt: moscowDayRange(filter.dateFrom, filter.dateTo),
    }),
  };

  const [writeOffs, total] = await Promise.all([
    prisma.writeOff.findMany({
      where,
      include: { sku: { select: { id: true, name: true, unit: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * perPage,
      take: perPage,
    }),
    prisma.writeOff.count({ where }),
  ]);

  return { writeOffs, total, page, perPage };
}

// ============================================================
// EXPIRATION TRACKING
// ============================================================

export async function getExpiringBatches(days: number = 7): Promise<ExpiringBatchRow[]> {
  const now = todayAsStoredDate();
  const cutoff = new Date(now.getTime() + days * 24 * 60 * 60 * 1000);

  const batches = await prisma.stockBatch.findMany({
    where: {
      expiresAt: { not: null, lte: cutoff },
      isExhausted: false,
      remainingQty: { gt: 0 },
    },
    include: {
      sku: { select: { id: true, name: true, unit: true } },
    },
    orderBy: { expiresAt: "asc" },
  });

  return batches.map((b) => {
    const expiresAt = b.expiresAt!;
    const msUntilExpiry = expiresAt.getTime() - now.getTime();
    const daysUntilExpiry = Math.floor(msUntilExpiry / (1000 * 60 * 60 * 24));
    return {
      batchId: b.id,
      skuId: b.skuId,
      skuName: b.sku.name,
      skuUnit: b.sku.unit,
      remainingQty: b.remainingQty,
      expiresAt: expiresAt.toISOString(),
      daysUntilExpiry,
    };
  });
}

// ============================================================
// INVENTORY AUDIT
// ============================================================

export async function createAudit(input: CreateAuditInput, startedById: string) {
  // Check no in-progress audit exists
  const existing = await prisma.inventoryAudit.findFirst({
    where: { status: "IN_PROGRESS" },
  });
  if (existing) {
    throw new InventoryError(
      "AUDIT_IN_PROGRESS",
      "Уже есть незавершённая инвентаризация"
    );
  }

  return prisma.inventoryAudit.create({
    data: {
      notes: input.notes ?? null,
      startedById,
    },
  });
}

export async function getAudit(id: string) {
  const audit = await prisma.inventoryAudit.findUnique({
    where: { id },
    include: {
      counts: {
        include: { sku: { select: { id: true, name: true, unit: true } } },
      },
    },
  });
  if (!audit) throw new InventoryError("AUDIT_NOT_FOUND", "Инвентаризация не найдена");
  return audit;
}

export async function listAudits() {
  return prisma.inventoryAudit.findMany({
    orderBy: { startedAt: "desc" },
    include: {
      counts: { select: { id: true } },
    },
  });
}

// Позиций сотни, на каждую несколько запросов: стандартных 5 секунд не хватит.
const AUDIT_TX_OPTIONS = { timeout: 30_000, maxWait: 5_000 };

export async function submitAuditCounts(
  auditId: string,
  counts: AuditCountInput[],
  _performedById: string
) {
  const audit = await prisma.inventoryAudit.findUnique({ where: { id: auditId } });
  if (!audit) throw new InventoryError("AUDIT_NOT_FOUND", "Инвентаризация не найдена");
  if (audit.status === "COMPLETED") {
    throw new InventoryError("AUDIT_COMPLETED", "Инвентаризация уже завершена");
  }

  await prisma.$transaction(async (tx) => {
    // Захват строки не даёт дописать подсчёт в инвентаризацию, которую в этот
    // момент завершают.
    const open = await tx.inventoryAudit.updateMany({
      where: { id: auditId, status: "IN_PROGRESS" },
      data: { status: "IN_PROGRESS" },
    });
    if (open.count === 0) {
      throw new InventoryError("AUDIT_COMPLETED", "Инвентаризация уже завершена");
    }

    const known = await tx.inventorySku.findMany({
      where: { id: { in: counts.map((c) => c.skuId) } },
      select: { id: true },
    });
    const knownIds = new Set(known.map((s) => s.id));

    for (const count of counts) {
      if (!knownIds.has(count.skuId)) continue;

      // Ожидаемое берём из партий: при завершении поправка ляжет на них, и
      // продажи между подсчётом и завершением не потеряются.
      const expectedQty = await getBatchStock(tx, count.skuId);
      const delta = count.actualQty - expectedQty;

      await tx.inventoryAuditCount.upsert({
        where: { auditId_skuId: { auditId, skuId: count.skuId } },
        create: {
          auditId,
          skuId: count.skuId,
          expectedQty,
          actualQty: count.actualQty,
          delta,
        },
        update: {
          expectedQty,
          actualQty: count.actualQty,
          delta,
        },
      });
    }
  }, AUDIT_TX_OPTIONS);

  return getAudit(auditId);
}

export async function finalizeAudit(auditId: string, completedById: string) {
  const audit = await prisma.inventoryAudit.findUnique({
    where: { id: auditId },
    select: { status: true },
  });
  if (!audit) throw new InventoryError("AUDIT_NOT_FOUND", "Инвентаризация не найдена");
  if (audit.status === "COMPLETED") {
    throw new InventoryError("AUDIT_COMPLETED", "Инвентаризация уже завершена");
  }

  await prisma.$transaction(async (tx) => {
    const claimed = await tx.inventoryAudit.updateMany({
      where: { id: auditId, status: "IN_PROGRESS" },
      data: { status: "COMPLETED", completedById, completedAt: new Date() },
    });
    if (claimed.count === 0) {
      throw new InventoryError("AUDIT_COMPLETED", "Инвентаризация уже завершена");
    }

    const counts = await tx.inventoryAuditCount.findMany({ where: { auditId } });
    if (counts.length === 0) {
      throw new InventoryError("AUDIT_EMPTY", "Нет позиций для завершения инвентаризации");
    }
    await lockSkus(tx, counts.map((c) => c.skuId));

    for (const count of counts) {
      if (count.delta === 0) continue;
      // Остаток — сумма партий, поэтому поправка идёт партиями: записанный мимо
      // них остаток стирала первая же продажа. Применяем расхождение, а не
      // подсчитанное число: между подсчётом и завершением товар мог продаваться.
      const parts = await applyBatchDelta(tx, count.skuId, count.delta);
      const { newStockQuantity } = await recalculateStock(tx, count.skuId);
      await recordStockMovements(tx, parts, {
        skuId: count.skuId,
        type: "AUDIT_ADJUSTMENT",
        balanceAfter: newStockQuantity,
        referenceType: "AUDIT",
        referenceId: auditId,
        performedById: completedById,
        note: `Корректировка по итогам инвентаризации: ${count.delta > 0 ? "+" : ""}${count.delta}`,
      });
    }

    await tx.inventoryAuditCount.updateMany({
      where: { auditId },
      data: { isConfirmed: true },
    });
  }, AUDIT_TX_OPTIONS);

  return getAudit(auditId);
}

// ============================================================
// STOCK MOVEMENTS LEDGER
// ============================================================

export async function listMovements(filter: MovementFilter) {
  const page = filter.page ?? 1;
  const perPage = filter.perPage ?? 50;

  const where: Prisma.StockMovementWhereInput = {
    ...(filter.skuId && { skuId: filter.skuId }),
    ...(filter.type && { type: filter.type }),
    ...(filter.referenceType && { referenceType: filter.referenceType }),
    ...(filter.performedById && { performedById: filter.performedById }),
    ...((filter.dateFrom || filter.dateTo) && {
      createdAt: moscowDayRange(filter.dateFrom, filter.dateTo),
    }),
  };

  const [movements, total] = await Promise.all([
    prisma.stockMovement.findMany({
      where,
      include: { sku: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * perPage,
      take: perPage,
    }),
    prisma.stockMovement.count({ where }),
  ]);

  return { movements, total, page, perPage };
}

// ============================================================
// CAFE INTEGRATION — menu auto-disable/enable
// ============================================================

export async function autoDisableMenuItems(skuId: string) {
  const sku = await prisma.inventorySku.findUnique({
    where: { id: skuId },
    select: { stockQuantity: true },
  });
  if (!sku || sku.stockQuantity > 0) return;

  // Disable menu items that are currently auto-available and linked to this SKU
  await prisma.menuItem.updateMany({
    where: {
      inventorySkuId: skuId,
      isAvailable: true,
      autoDisabledByStock: false,
    },
    data: {
      isAvailable: false,
      autoDisabledByStock: true,
    },
  });
}

export async function autoEnableMenuItems(skuId: string) {
  const sku = await prisma.inventorySku.findUnique({
    where: { id: skuId },
    select: { stockQuantity: true },
  });
  if (!sku || sku.stockQuantity <= 0) return;

  // Re-enable only items that were auto-disabled
  await prisma.menuItem.updateMany({
    where: {
      inventorySkuId: skuId,
      isAvailable: false,
      autoDisabledByStock: true,
    },
    data: {
      isAvailable: true,
      autoDisabledByStock: false,
    },
  });
}

export async function linkMenuItemToSku(menuItemId: string, inventorySkuId: string | null) {
  return prisma.menuItem.update({
    where: { id: menuItemId },
    data: {
      inventorySkuId,
      // Reset auto-disable state when relinking
      ...(inventorySkuId === null && { autoDisabledByStock: false }),
    },
    select: { id: true, name: true, inventorySkuId: true, autoDisabledByStock: true },
  });
}

// ============================================================
// DASHBOARD (SUPERADMIN)
// ============================================================

export async function getInventoryDashboard() {
  const [skus, recentMovements] = await Promise.all([
    prisma.inventorySku.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        stockQuantity: true,
        lowStockThreshold: true,
        price: true,
        batches: {
          where: { isExhausted: false },
          select: { costPerUnit: true, remainingQty: true },
        },
      },
    }),
    prisma.stockMovement.findMany({
      where: {
        // RELEASE — возврат при отмене: вычитается из проданного.
        type: { in: ["SALE", "RELEASE"] },
        createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) },
      },
      include: { sku: { select: { id: true, name: true, price: true } } },
      orderBy: { createdAt: "desc" },
    }),
  ]);

  // Stock value at purchase price
  let totalStockValueAtCost = 0;
  let totalPotentialRevenue = 0;
  let outOfStockCount = 0;
  let belowThresholdCount = 0;

  for (const sku of skus) {
    const salePrice = Number(sku.price);
    totalPotentialRevenue += salePrice * sku.stockQuantity;

    for (const batch of sku.batches) {
      if (batch.costPerUnit) {
        totalStockValueAtCost += Number(batch.costPerUnit) * batch.remainingQty;
      }
    }

    if (sku.stockQuantity === 0) outOfStockCount++;
    else if (sku.stockQuantity < sku.lowStockThreshold) belowThresholdCount++;
  }

  const grossMargin =
    totalPotentialRevenue > 0
      ? ((totalPotentialRevenue - totalStockValueAtCost) / totalPotentialRevenue) * 100
      : 0;

  // Top sellers (last 30 days)
  const skuSales: Record<string, { id: string; name: string; qty: number; revenue: number }> = {};
  for (const m of recentMovements) {
    const qty = -m.delta;
    const revenue = Number(m.sku.price) * qty;
    if (!skuSales[m.skuId]) {
      skuSales[m.skuId] = { id: m.skuId, name: m.sku.name, qty: 0, revenue: 0 };
    }
    skuSales[m.skuId].qty += qty;
    skuSales[m.skuId].revenue += revenue;
  }

  const topSellers = Object.values(skuSales)
    .filter((s) => s.qty > 0)
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 10);

  // Write-offs (last 30 days)
  const writeOffs = await prisma.writeOff.aggregate({
    where: { createdAt: { gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
    _sum: { quantity: true },
  });

  return {
    totalStockValueAtCost: totalStockValueAtCost.toFixed(2),
    totalPotentialRevenue: totalPotentialRevenue.toFixed(2),
    grossMarginPercent: grossMargin.toFixed(1),
    stockStatus: {
      outOfStock: outOfStockCount,
      belowThreshold: belowThresholdCount,
      healthy: skus.length - outOfStockCount - belowThresholdCount,
      total: skus.length,
    },
    topSellers30Days: topSellers.map((s) => ({
      ...s,
      revenue: s.revenue.toFixed(2),
    })),
    writeOffsQty30Days: writeOffs._sum.quantity ?? 0,
  };
}

// ============================================================
// HELPERS
// ============================================================

const WRITE_OFF_REASON_LABELS: Record<string, string> = {
  EXPIRED: "Истёк срок годности",
  DAMAGED: "Повреждён",
  LOST: "Утерян",
  OTHER: "Иное",
};
