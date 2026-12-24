import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, type Booking } from "@prisma/client";

vi.mock("@/lib/db", () => ({ prisma: {
  booking: { findFirst: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  resource: { findUnique: vi.fn(), findFirst: vi.fn() },
  user: { findUnique: vi.fn() },
  module: { findUnique: vi.fn() },
  financialTransaction: { create: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(), $executeRaw: vi.fn(),
} }));
vi.mock("@/lib/logger", () => ({ log: { error: vi.fn(), warn: vi.fn() }, logAudit: vi.fn() }));
vi.mock("@/modules/notifications/queue", () => ({ enqueueNotification: vi.fn() }));
vi.mock("@/modules/payments/service", () => ({
  createOnlinePayment: vi.fn(),
  autoRefundOnCancellation: vi.fn().mockResolvedValue({ refunded: false }),
}));
vi.mock("@/modules/inventory/service", () => ({
  validateAndSnapshotItems: vi.fn(), saleBookingItems: vi.fn(), returnBookingItems: vi.fn(),
}));
vi.mock("@/modules/clients/service", () => ({ upsertClientByPhone: vi.fn() }));

import { prisma } from "@/lib/db";
import { enqueueNotification } from "@/modules/notifications/queue";
import { returnBookingItems, saleBookingItems } from "@/modules/inventory/service";
import {
  cancelBooking,
  checkInBooking,
  markNoShow,
  rescheduleBooking,
  rescheduleBookingByClient,
  softDeleteBooking,
  updateBookingStatus,
} from "../service";

const ITEMS = [{ skuId: "sku-1", skuName: "Уголь", quantity: 2, priceAtBooking: "300" }];
let stored: Booking;
let clock = 0;

/** Чужая запись между чтением и нашей записью: вебхук оплаты зачёл деньги. */
function payOnlineMeanwhile() {
  stored = {
    ...stored,
    metadata: { ...(stored.metadata as object), onlinePaidAmount: "1500" },
    updatedAt: new Date(++clock),
  };
}

type Where = { id: string; status?: Booking["status"] | { in: Booking["status"][] }; updatedAt?: Date };
function matches(where: Where) {
  if (where.id !== stored.id) return false;
  if (typeof where.status === "string" && where.status !== stored.status) return false;
  if (typeof where.status === "object" && !where.status.in.includes(stored.status)) return false;
  return !where.updatedAt || where.updatedAt.getTime() === stored.updatedAt.getTime();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-28T10:00:00Z"));
  clock = 1_000;
  stored = {
    id: "bk-1", resourceId: "res-1", moduleSlug: "gazebos", status: "CONFIRMED", userId: "user-1",
    date: new Date("2026-10-28"), startTime: new Date("2026-10-28T09:00:00Z"),
    endTime: new Date("2026-10-28T13:00:00Z"), updatedAt: new Date(clock),
    metadata: { totalPrice: "1500" }, deletedAt: null, clientName: "Гость",
  } as unknown as Booking;

  vi.mocked(prisma.module.findUnique).mockResolvedValue({ config: {} } as never);
  vi.mocked(prisma.resource.findUnique).mockResolvedValue({ id: "res-1", name: "Беседка №1" } as never);
  vi.mocked(prisma.resource.findFirst).mockResolvedValue({ id: "res-1", name: "Беседка №1", pricePerHour: 375, capacity: 10 } as never);
  vi.mocked(prisma.$transaction).mockImplementation((async (fn: (tx: unknown) => unknown) => fn(prisma)) as never);
  vi.mocked(prisma.booking.findFirst).mockImplementation((async ({ where }: { where: { id: unknown } }) =>
    typeof where.id === "string" ? structuredClone(stored) : null) as never);
  vi.mocked(prisma.booking.findUniqueOrThrow).mockImplementation((async () => structuredClone(stored)) as never);
  // Условный UPDATE в PostgreSQL: устаревшее условие не находит строку, а
  // запись по одному `id` молча затёрла бы чужое изменение.
  vi.mocked(prisma.booking.update).mockImplementation((async ({ where, data }: { where: Where; data: Partial<Booking> }) => {
    if (!matches(where)) {
      throw new Prisma.PrismaClientKnownRequestError("not found", { code: "P2025", clientVersion: "6" });
    }
    stored = { ...stored, ...data, updatedAt: new Date(++clock) };
    return structuredClone(stored);
  }) as never);
  vi.mocked(prisma.booking.updateMany).mockImplementation((async ({ where, data }: { where: Where; data: Partial<Booking> }) => {
    if (!matches(where)) return { count: 0 };
    stored = { ...stored, ...data, updatedAt: new Date(++clock) };
    return { count: 1 };
  }) as never);
});
afterEach(() => vi.useRealTimers());

const actions: Array<{ name: string; from?: Booking["status"]; at?: string; run: () => Promise<unknown> }> = [
  { name: "отмена менеджером", run: () => updateBookingStatus("bk-1", "CANCELLED", "m1") },
  { name: "подтверждение", from: "PENDING", run: () => updateBookingStatus("bk-1", "CONFIRMED", "m1") },
  { name: "завершение", run: () => updateBookingStatus("bk-1", "COMPLETED", "m1", undefined, 1500, 0) },
  { name: "отмена клиентом", at: "2026-10-20T10:00:00Z", run: () => cancelBooking("bk-1", "user-1") },
  { name: "заезд", run: () => checkInBooking("bk-1", "m1") },
  { name: "неявка", run: () => markNoShow("bk-1", "m1") },
  { name: "удаление", run: () => softDeleteBooking("bk-1", "m1") },
  {
    name: "перенос менеджером", at: "2026-10-20T10:00:00Z",
    run: () => rescheduleBooking("bk-1", { date: "2026-10-29" }, "m1"),
  },
  {
    name: "перенос клиентом", at: "2026-10-20T10:00:00Z",
    run: () => rescheduleBookingByClient("bk-1", { date: "2026-10-29", startTime: "12:00", endTime: "16:00" }),
  },
];

describe("беседки: смена статуса наперегонки с оплатой", () => {
  it.each(actions)("$name не затирает деньги, зачтённые после чтения брони", async ({ from, at, run }) => {
    if (from) stored.status = from;
    if (at) vi.setSystemTime(new Date(at));
    const status = stored.status;
    vi.mocked(prisma.booking.findFirst).mockImplementationOnce((async () => {
      const snapshot = structuredClone(stored);
      payOnlineMeanwhile();
      return snapshot;
    }) as never);

    await expect(run()).rejects.toMatchObject({ code: "BOOKING_CHANGED" });

    expect(stored.status).toBe(status);
    expect(stored.deletedAt).toBeNull();
    expect(stored.metadata).toMatchObject({ onlinePaidAmount: "1500" });
    expect(prisma.financialTransaction.create).not.toHaveBeenCalled();
    expect(enqueueNotification).not.toHaveBeenCalled();
  });

  it.each(actions)("$name проходит, когда бронь никто не менял", async ({ from, at, run }) => {
    if (from) stored.status = from;
    if (at) vi.setSystemTime(new Date(at));
    const before = stored.updatedAt.getTime();
    await run();
    expect(stored.updatedAt.getTime()).toBeGreaterThan(before);
  });

  it("ручные действия проходят и после того, как вебхук зачёл оплату", async () => {
    stored.status = "PENDING";
    payOnlineMeanwhile();
    stored.status = "CONFIRMED";

    await checkInBooking("bk-1", "m1");
    await updateBookingStatus("bk-1", "COMPLETED", "m1", undefined, 0, 0);

    expect(stored.status).toBe("COMPLETED");
    expect(stored.metadata).toMatchObject({ onlinePaidAmount: "1500" });
    // Деньги пришли онлайн — своей строки в кассе завершение не создаёт.
    expect(prisma.financialTransaction.create).not.toHaveBeenCalled();
  });

  it("двойной клик «Подтвердить» списывает товар один раз", async () => {
    stored.status = "PENDING";
    stored.metadata = { totalPrice: "1500", items: ITEMS } as never;

    const results = await Promise.allSettled([
      updateBookingStatus("bk-1", "CONFIRMED", "m1"),
      updateBookingStatus("bk-1", "CONFIRMED", "m1"),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(saleBookingItems).toHaveBeenCalledTimes(1);
  });

  it("двойная отмена возвращает товар на склад один раз", async () => {
    stored.metadata = { totalPrice: "1500", items: ITEMS } as never;

    await Promise.allSettled([
      updateBookingStatus("bk-1", "CANCELLED", "m1"),
      updateBookingStatus("bk-1", "CANCELLED", "m1"),
    ]);

    expect(stored.status).toBe("CANCELLED");
    expect(returnBookingItems).toHaveBeenCalledTimes(1);
  });

  it("второе завершение получает ALREADY_COMPLETED, а не «бронь изменилась»", async () => {
    const results = await Promise.allSettled([
      updateBookingStatus("bk-1", "COMPLETED", "m1", undefined, 1500, 0),
      updateBookingStatus("bk-1", "COMPLETED", "m1", undefined, 1500, 0),
    ]);

    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ code: "ALREADY_COMPLETED" });
    expect(prisma.financialTransaction.create).toHaveBeenCalledTimes(1);
  });
});

describe("softDeleteBooking", () => {
  it("возвращает на склад товары подтверждённой брони", async () => {
    stored.metadata = { items: ITEMS } as never;

    await softDeleteBooking("bk-1", "admin-1");

    expect(stored.deletedAt).toBeInstanceOf(Date);
    expect(returnBookingItems).toHaveBeenCalledWith(expect.anything(), "bk-1", "gazebos", ITEMS, "admin-1");
  });

  it("неподтверждённая бронь товар не списывала — возвращать нечего", async () => {
    stored.status = "PENDING";
    stored.metadata = { items: ITEMS } as never;

    await softDeleteBooking("bk-1", "admin-1");

    expect(stored.deletedAt).toBeInstanceOf(Date);
    expect(returnBookingItems).not.toHaveBeenCalled();
  });
});
