import { beforeEach, describe, expect, it, vi } from "vitest";

const db = await vi.hoisted(async () => (await import("./fake-stock-db")).createFakeStockDb());
vi.mock("@/lib/db", () => ({ prisma: db.prisma }));
vi.mock("../alerts", () => ({ checkAndSendLowStockAlert: vi.fn() }));
vi.mock("../notifications", () => ({
  notifyModuleAdmins: vi.fn(),
  notifyUser: vi.fn(),
  buildReceiptCreatedMessage: vi.fn(),
  buildReceiptConfirmedMessage: vi.fn(),
  buildReceiptProblemMessage: vi.fn(),
  buildReceiptCorrectedMessage: vi.fn(),
}));

import { prisma } from "@/lib/db";
import {
  adjustStock,
  createSku,
  returnBookingItems,
  saleBookingItems,
  sellAvailableBookingItems,
  voidTransaction,
} from "../service";
import {
  confirmReceipt,
  correctReceipt,
  createBatchWriteOff,
  createStockReceipt,
  createWriteOff,
  deleteStockReceipt,
  editDraftReceipt,
  finalizeAudit,
  flagProblem,
  submitAuditCounts,
} from "../service-v2";
import { receiveStock } from "../service";
import { updateReceipt } from "../stock";

const item = (skuId: string, quantity: number) => ({ skuId, skuName: skuId, quantity, priceAtBooking: "100" });
const sale = (bookingId: string, ...items: ReturnType<typeof item>[]) =>
  prisma.$transaction((tx) => saleBookingItems(tx, bookingId, "ps-park", items, "u1"));
const codes = (tasks: Promise<unknown>[]) =>
  Promise.all(tasks.map((t) => t.then(() => "ok", (e: { code?: string }) => e.code ?? String(e)))).then((r) => r.sort());

beforeEach(() => db.reset());

it("оплаченная бронь: списываем то, что есть, а нехватку возвращаем списком", async () => {
  db.addSku("cola", 1);
  db.addSku("water", 5);
  const missing = await prisma.$transaction((tx) =>
    sellAvailableBookingItems(tx, "b1", "gazebos", [item("cola", 2), item("water", 2)], "system"),
  );
  expect(missing).toEqual([item("cola", 2)]);
  expect(db.stock("cola")).toEqual([1, 1]);
  expect(db.stock("water")).toEqual([3, 3]);
});

describe("инвентаризация", () => {
  beforeEach(() => {
    db.tables.inventoryAudit.push({ id: "a1", status: "IN_PROGRESS" });
  });

  it("поправка ложится на партии и переживает следующую продажу", async () => {
    db.addSku("cola", 10);
    await submitAuditCounts("a1", [{ skuId: "cola", actualQty: 7 }], "u1");
    await finalizeAudit("a1", "u1");
    expect(db.stock("cola")).toEqual([7, 7]);
    await sale("b1", item("cola", 1));
    expect(db.stock("cola")).toEqual([6, 6]);
    expect(db.journal("cola")).toEqual(["AUDIT_ADJUSTMENT -3→7", "SALE -1→6"]);
  });

  it("совпавший подсчёт не трогает остаток, даже если партий у товара нет", async () => {
    db.addSku("cola", 10, 0);
    db.tables.inventoryAuditCount.push({ id: "c1", auditId: "a1", skuId: "cola", expectedQty: 10, actualQty: 10, delta: 0 });
    await finalizeAudit("a1", "u1");
    expect(db.stock("cola")[0]).toBe(10);
  });

  it("продажа между подсчётом и завершением не теряется", async () => {
    db.addSku("cola", 10);
    await submitAuditCounts("a1", [{ skuId: "cola", actualQty: 12 }], "u1");
    await sale("b1", item("cola", 3));
    await finalizeAudit("a1", "u1");
    expect(db.stock("cola")).toEqual([9, 9]);
  });

  it("старое расхождение карточки и партий новый подсчёт исправляет", async () => {
    db.addSku("cola", 7, 10);
    await submitAuditCounts("a1", [{ skuId: "cola", actualQty: 7 }], "u1");
    await finalizeAudit("a1", "u1");
    expect(db.stock("cola")).toEqual([7, 7]);
  });

  it("второе завершение отклоняется и не применяет поправку ещё раз", async () => {
    db.addSku("cola", 10);
    await submitAuditCounts("a1", [{ skuId: "cola", actualQty: 7 }], "u1");
    expect(await codes([finalizeAudit("a1", "u1"), finalizeAudit("a1", "u1")])).toEqual(["AUDIT_COMPLETED", "ok"]);
    expect(db.stock("cola")).toEqual([7, 7]);
  });
});

describe("параллельные операции с одним товаром", () => {
  it("две продажи не затирают друг друга", async () => {
    db.addSku("cola", 10);
    await Promise.all([sale("b1", item("cola", 2)), sale("b2", item("cola", 1))]);
    expect(db.stock("cola")).toEqual([7, 7]);
  });

  it("корзины с товарами в разном порядке не блокируют друг друга", async () => {
    db.addSku("cola", 10);
    db.addSku("chips", 10);
    await Promise.all([
      sale("b1", item("cola", 1), item("chips", 1)),
      sale("b2", item("chips", 1), item("cola", 1)),
      createBatchWriteOff(
        [
          { skuId: "chips", quantity: 1, reason: "LOST" },
          { skuId: "cola", quantity: 1, reason: "LOST" },
        ],
        "u1"
      ),
    ]);
    expect([db.stock("cola"), db.stock("chips")]).toEqual([[7, 7], [7, 7]]);
  });

  it("последнюю единицу продают один раз", async () => {
    db.addSku("cola", 1);
    expect(await codes([sale("b1", item("cola", 1)), sale("b2", item("cola", 1))])).toEqual([
      "INVENTORY_INSUFFICIENT",
      "ok",
    ]);
  });

  it("списание партии, корректировка и правка прихода ждут продажу", async () => {
    db.addSku("cola", 10);
    await Promise.all([
      sale("b1", item("cola", 2)),
      createWriteOff({ skuId: "cola", batchId: "cola-batch", quantity: 3, reason: "DAMAGED" }, "u1"),
    ]);
    expect(db.stock("cola")).toEqual([5, 5]);

    await Promise.all([sale("b2", item("cola", 1)), adjustStock({ skuId: "cola", targetQuantity: 20, note: "x" }, "u1")]);
    expect(db.stock("cola")).toEqual([20, 20]);

    db.addSku("chips", 0);
    const { transactionId } = await receiveStock({ skuId: "chips", quantity: 10 }, "u1");
    await Promise.all([updateReceipt(transactionId, { quantity: 15 }, "u1"), sale("b3", item("chips", 4))]);
    expect(db.stock("chips")).toEqual([11, 11]);
  });
});

describe("продажа, возврат и журнал", () => {
  it("пишет движения с нарастающим остатком по каждой партии", async () => {
    db.addSku("cola", 3);
    await receiveStock({ skuId: "cola", quantity: 5 }, "u1");
    await sale("b1", item("cola", 4));
    await prisma.$transaction((tx) => returnBookingItems(tx, "b1", "ps-park", [item("cola", 4)], "u1"));
    expect(db.journal("cola")).toEqual(["RECEIPT 5→8", "SALE -3→5", "SALE -1→4", "RELEASE 4→8"]);
    expect(db.tables.stockMovement.slice(1).every((m) => m.referenceType === "BOOKING" && m.referenceId === "b1")).toBe(true);
  });

  it("остаток без партии (старые товары) не обнуляется первой продажей", async () => {
    db.addSku("cola", 10, 0);
    await sale("b1", item("cola", 2));
    expect(db.stock("cola")).toEqual([8, 8]);
  });

  it("начальный остаток нового товара заводит партию", async () => {
    const sku = await createSku({ name: "Кола", category: "Напитки", price: 100, initialStock: 10 }, "u1");
    await sale("b1", item(sku.id, 2));
    expect(db.stock(sku.id)).toEqual([8, 8]);
  });
});

describe("аннулирование", () => {
  const lastTx = () => db.tables.inventoryTransaction.at(-1)!.id;

  it("корректировку отменяет в обратную сторону", async () => {
    db.addSku("cola", 10);
    await adjustStock({ skuId: "cola", targetQuantity: 15, note: "нашли" }, "u1");
    await voidTransaction(lastTx(), "u1", "ошибка");
    expect(db.stock("cola")).toEqual([10, 10]);

    await adjustStock({ skuId: "cola", targetQuantity: 4, note: "недостача" }, "u1");
    await voidTransaction(lastTx(), "u1");
    expect(db.stock("cola")).toEqual([10, 10]);
  });

  it("направление старой корректировки берёт из примечания, без него — отказ", async () => {
    db.addSku("cola", 15);
    const old = { skuId: "cola", type: "ADJUSTMENT", quantity: 5, isVoided: false };
    db.tables.inventoryTransaction.push({ id: "t1", ...old, note: "пересчёт (+5 шт)" }, { id: "t2", ...old, note: "пересчёт" });
    await voidTransaction("t1", "u1");
    expect(db.stock("cola")).toEqual([10, 10]);
    await expect(voidTransaction("t2", "u1")).rejects.toMatchObject({ code: "ADJUSTMENT_DIRECTION_UNKNOWN" });
  });

  it("двойное нажатие возвращает товар один раз", async () => {
    db.addSku("cola", 10);
    await sale("b1", item("cola", 4));
    expect(await codes([voidTransaction(lastTx(), "u1"), voidTransaction(lastTx(), "u1")])).toEqual([
      "TRANSACTION_ALREADY_VOIDED",
      "ok",
    ]);
    expect(db.stock("cola")).toEqual([10, 10]);
  });
});

describe("приход", () => {
  async function draft(...items: Array<{ skuId: string; quantity: number; costPerUnit?: number; expiresAt?: string }>) {
    const { receiptId } = await createStockReceipt({ receivedAt: "2026-12-20", items }, "u1");
    return receiptId;
  }

  it("два одновременных подтверждения приходуют товар один раз", async () => {
    db.addSku("cola", 0);
    const id = await draft({ skuId: "cola", quantity: 5 });
    expect(await codes([confirmReceipt(id, "u1"), confirmReceipt(id, "u1")])).toEqual(["INVALID_STATUS", "ok"]);
    expect(db.stock("cola")).toEqual([5, 5]);
  });

  it("проблема после подтверждения: правки черновика нет, повторное подтверждение не приходует", async () => {
    db.addSku("cola", 0);
    const id = await draft({ skuId: "cola", quantity: 5 });
    await confirmReceipt(id, "u1");
    await flagProblem(id, "не хватает двух бутылок", "u1");
    await expect(
      editDraftReceipt(id, { items: [{ skuId: "cola", quantity: 9 }] }, "u1")
    ).rejects.toMatchObject({ code: "INVALID_STATUS" });
    expect(await confirmReceipt(id, "u1")).toMatchObject({ status: "CONFIRMED", batchIds: [] });
    expect(db.stock("cola")).toEqual([5, 5]);
  });

  it("проблему подтверждённого прихода решает коррекция", async () => {
    db.addSku("cola", 0);
    const id = await draft({ skuId: "cola", quantity: 5 });
    await confirmReceipt(id, "u1");
    await flagProblem(id, "не хватает двух бутылок", "u1");
    await correctReceipt(id, { items: [{ skuId: "cola", quantity: 3 }], correctionReason: "недовоз" }, "u1");
    expect(db.stock("cola")).toEqual([3, 3]);
  });

  it("коррекция сохраняет шапку, цену и срок, списывает из своей партии", async () => {
    db.addSku("cola", 4); // старая партия
    db.addSku("chips", 0);
    const id = await draft({ skuId: "cola", quantity: 5, costPerUnit: 10 });
    await confirmReceipt(id, "u1");
    await correctReceipt(
      id,
      {
        items: [
          { skuId: "cola", quantity: 3, costPerUnit: 12 },
          { skuId: "chips", quantity: 2, costPerUnit: 7, expiresAt: "2027-02-02" },
        ],
        correctionReason: "недовоз",
        supplierId: "s1",
        invoiceNumber: "INV-7",
        receivedAt: "2026-12-19",
        notes: null,
      },
      "u1"
    );
    expect(db.tables.stockReceipt[0]).toMatchObject({
      status: "CORRECTED",
      supplierId: "s1",
      invoiceNumber: "INV-7",
      receivedAt: new Date("2026-12-19"),
      notes: null,
    });
    expect(db.stock("cola")).toEqual([7, 7]);
    expect(db.tables.stockBatch.find((b) => b.id === "cola-batch")?.remainingQty).toBe(4);
    expect(db.tables.stockBatch.find((b) => b.skuId === "chips")).toMatchObject({
      costPerUnit: 7,
      expiresAt: new Date("2027-02-02"),
      receiptDate: new Date("2026-12-19"),
    });
    expect(db.tables.stockBatch.find((b) => b.skuId === "cola" && b.id !== "cola-batch")?.costPerUnit).toBe(12);
    expect(db.tables.stockReceiptItem.every((i) => i.batchId)).toBe(true);
  });

  it("удаление исправленного прихода убирает его партии, даже если связь позиций потеряна", async () => {
    db.addSku("cola", 4);
    const id = await draft({ skuId: "cola", quantity: 5 });
    await confirmReceipt(id, "u1");
    await correctReceipt(id, { items: [{ skuId: "cola", quantity: 6 }], correctionReason: "ещё одна" }, "u1");
    // Так выглядят приходы, исправленные до переноса batchId.
    db.tables.stockReceiptItem.forEach((i) => (i.batchId = null));
    await deleteStockReceipt(id, "u1");
    expect(db.stock("cola")).toEqual([4, 4]);
    expect(db.journal("cola").at(-1)).toBe("MANUAL_CORRECTION -6→4");
    expect(db.tables.stockReceipt).toHaveLength(0);
  });

  it("удаление черновика не пересчитывает остаток товаров", async () => {
    db.addSku("cola", 7, 10);
    await deleteStockReceipt(await draft({ skuId: "cola", quantity: 5 }), "u1");
    expect(db.stock("cola")).toEqual([7, 10]);
  });
});
