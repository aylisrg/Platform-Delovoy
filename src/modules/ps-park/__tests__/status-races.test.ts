import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma, type Booking } from "@prisma/client";

vi.mock("@/lib/db", () => ({ prisma: {
  booking: {
    findFirst: vi.fn(), findMany: vi.fn(), findUniqueOrThrow: vi.fn(), update: vi.fn(), updateMany: vi.fn(),
  },
  resource: { findUnique: vi.fn() },
  user: { findUnique: vi.fn() },
  module: { findUnique: vi.fn() },
  financialTransaction: { create: vi.fn() },
  auditLog: { create: vi.fn() },
  $transaction: vi.fn(), $executeRaw: vi.fn(),
} }));
vi.mock("@/lib/logger", () => ({ log: { error: vi.fn() } }));
vi.mock("@/modules/notifications/queue", () => ({ enqueueNotification: vi.fn() }));
vi.mock("@/modules/payments/service", () => ({ createOnlinePayment: vi.fn(), getBookingPaymentSummaries: vi.fn() }));
vi.mock("@/modules/inventory/service", () => ({
  validateAndSnapshotItems: vi.fn(), saleBookingItems: vi.fn(), returnBookingItems: vi.fn(),
}));
vi.mock("@/modules/clients/service", () => ({ upsertClientByPhone: vi.fn() }));
vi.mock("@/modules/subscriptions/service", () => ({ getActiveSubscriptionForUser: vi.fn() }));
vi.mock("@/modules/subscriptions/debit", () => ({
  debitFromSession: vi.fn(), SubscriptionDebitError: class extends Error {},
}));

import { prisma } from "@/lib/db";
import { returnBookingItems, saleBookingItems, validateAndSnapshotItems } from "@/modules/inventory/service";
import {
  addItemsToBooking,
  autoCompleteExpiredSessions,
  cancelBooking,
  checkInBooking,
  markNoShow,
  softDeleteBooking,
  updateBookingStatus,
} from "../service";

const ITEMS = [{ skuId: "sku-1", skuName: "Кола", quantity: 2, priceAtBooking: "150" }];
let stored: Booking;
let version = 0;

/** Чужая запись между чтением и нашей записью: вебхук зачёл оплату счёта. */
function payOnlineMeanwhile() {
  stored = {
    ...stored,
    metadata: { ...(stored.metadata as object), onlinePaidAmount: "1000" },
    updatedAt: new Date(++version),
  };
}
/** Первое чтение брони отдаёт снимок, который тут же устаревает. */
function staleFirstRead() {
  vi.mocked(prisma.booking.findFirst).mockImplementationOnce((async () => {
    const snapshot = structuredClone(stored);
    payOnlineMeanwhile();
    return snapshot;
  }) as never);
}

type Where = { id: string; status?: Booking["status"] | { in: Booking["status"][] }; updatedAt?: Date };
function matches(where: Where) {
  if (typeof where.status === "string" && where.status !== stored.status) return false;
  if (typeof where.status === "object" && !where.status.in.includes(stored.status)) return false;
  return !where.updatedAt || where.updatedAt.getTime() === stored.updatedAt.getTime();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] });
  // Сессия 12:00–14:00 МСК, сейчас 14:30 — время вышло, гость не рассчитан.
  vi.setSystemTime(new Date("2026-10-28T11:30:00Z"));
  version = 1_000;
  stored = {
    id: "s-1", resourceId: "table-1", moduleSlug: "ps-park", status: "CONFIRMED", userId: "user-1",
    date: new Date("2026-10-28"), startTime: new Date("2026-10-28T09:00:00Z"),
    endTime: new Date("2026-10-28T11:00:00Z"), updatedAt: new Date(version),
    metadata: { totalPrice: "1000" }, deletedAt: null, clientName: "Гость",
  } as unknown as Booking;

  vi.mocked(prisma.module.findUnique).mockResolvedValue({ config: {} } as never);
  vi.mocked(prisma.resource.findUnique).mockResolvedValue({ id: "table-1", name: "Стол 1", pricePerHour: 500 } as never);
  vi.mocked(validateAndSnapshotItems).mockResolvedValue({ snapshots: ITEMS, itemsTotal: 300 } as never);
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
    stored = { ...stored, ...data, updatedAt: new Date(++version) };
    return structuredClone(stored);
  }) as never);
  vi.mocked(prisma.booking.updateMany).mockImplementation((async ({ where, data }: { where: Where; data: Partial<Booking> }) => {
    if (!matches(where)) return { count: 0 };
    stored = { ...stored, ...data, updatedAt: new Date(++version) };
    return { count: 1 };
  }) as never);
});
afterEach(() => vi.useRealTimers());

const actions: Array<{ name: string; from?: Booking["status"]; at?: string; items?: boolean; run: () => Promise<unknown> }> = [
  { name: "подтверждение", from: "PENDING", run: () => updateBookingStatus("s-1", "CONFIRMED", "m1") },
  { name: "подтверждение с товарами", from: "PENDING", items: true, run: () => updateBookingStatus("s-1", "CONFIRMED", "m1") },
  { name: "отмена менеджером", run: () => updateBookingStatus("s-1", "CANCELLED", "m1") },
  { name: "отмена менеджером с товарами", items: true, run: () => updateBookingStatus("s-1", "CANCELLED", "m1") },
  { name: "завершение", run: () => updateBookingStatus("s-1", "COMPLETED", "m1", undefined, 1000, 0) },
  { name: "отмена клиентом", at: "2026-10-20T10:00:00Z", run: () => cancelBooking("s-1", "user-1") },
  { name: "заезд", run: () => checkInBooking("s-1", "m1") },
  { name: "неявка", run: () => markNoShow("s-1", "m1") },
  { name: "товары к ожидающей брони", from: "PENDING", run: () => addItemsToBooking("s-1", "m1", []) },
  { name: "товары к идущей сессии", run: () => addItemsToBooking("s-1", "m1", []) },
  { name: "удаление", run: () => softDeleteBooking("s-1", "m1") },
  { name: "удаление с товарами", items: true, run: () => softDeleteBooking("s-1", "m1") },
];

function arrange({ from, at, items }: (typeof actions)[number]) {
  if (from) stored.status = from;
  if (at) vi.setSystemTime(new Date(at));
  if (items) stored.metadata = { totalPrice: "1300", items: ITEMS } as never;
}

describe("Плей Парк: смена статуса наперегонки с оплатой", () => {
  it.each(actions)("$name не затирает деньги, зачтённые после чтения брони", async (action) => {
    arrange(action);
    const status = stored.status;
    staleFirstRead();

    await expect(action.run()).rejects.toMatchObject({ code: "BOOKING_CHANGED" });

    expect(stored.status).toBe(status);
    expect(stored.deletedAt).toBeNull();
    expect(stored.metadata).toMatchObject({ onlinePaidAmount: "1000" });
    expect(prisma.financialTransaction.create).not.toHaveBeenCalled();
    expect(saleBookingItems).not.toHaveBeenCalled();
    expect(returnBookingItems).not.toHaveBeenCalled();
  });

  it.each(actions)("$name проходит, когда бронь никто не менял", async (action) => {
    arrange(action);
    const before = stored.updatedAt.getTime();
    await action.run();
    expect(stored.updatedAt.getTime()).toBeGreaterThan(before);
  });

  it("ручные действия проходят и после того, как вебхук зачёл оплату", async () => {
    payOnlineMeanwhile();
    await checkInBooking("s-1", "m1");
    await addItemsToBooking("s-1", "m1", []);
    await updateBookingStatus("s-1", "COMPLETED", "m1", undefined, 300, 0);

    expect(stored.status).toBe("COMPLETED");
    expect(stored.metadata).toMatchObject({ onlinePaidAmount: "1000", itemsTotal: "300.00" });
  });

  it("двойной клик «Подтвердить» списывает товар один раз", async () => {
    stored.status = "PENDING";
    stored.metadata = { items: ITEMS } as never;

    const results = await Promise.allSettled([
      updateBookingStatus("s-1", "CONFIRMED", "m1"),
      updateBookingStatus("s-1", "CONFIRMED", "m1"),
    ]);

    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(saleBookingItems).toHaveBeenCalledTimes(1);
  });

  it("второе завершение получает ALREADY_COMPLETED, а не «бронь изменилась»", async () => {
    const results = await Promise.allSettled([
      updateBookingStatus("s-1", "COMPLETED", "m1", undefined, 1000, 0),
      updateBookingStatus("s-1", "COMPLETED", "m1", undefined, 1000, 0),
    ]);

    const failed = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(failed.reason).toMatchObject({ code: "ALREADY_COMPLETED" });
    expect(prisma.financialTransaction.create).toHaveBeenCalledTimes(1);
  });

  it("клиент не отменяет сессию после заезда или неявки", async () => {
    for (const status of ["CHECKED_IN", "NO_SHOW"] as const) {
      stored.status = status;
      await expect(cancelBooking("s-1", "user-1", undefined, true)).rejects.toMatchObject({
        code: "INVALID_STATUS_TRANSITION",
      });
      expect(stored.status).toBe(status);
    }
  });
});

describe("крон автозавершения", () => {
  beforeEach(() => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([{ id: "s-1" }] as never);
  });

  it("завершает просроченную сессию, в том числе уже оплаченную онлайн", async () => {
    payOnlineMeanwhile();

    await expect(autoCompleteExpiredSessions("cron")).resolves.toEqual({ processed: 1, skipped: 0, errors: [] });
    expect(stored.status).toBe("COMPLETED");
  });

  it("бронь, которую меняют прямо сейчас, пропускает без ошибки и добирает следующим запуском", async () => {
    staleFirstRead();

    await expect(autoCompleteExpiredSessions("cron")).resolves.toEqual({ processed: 0, skipped: 1, errors: [] });
    expect(stored.status).toBe("CONFIRMED");

    await expect(autoCompleteExpiredSessions("cron")).resolves.toEqual({ processed: 1, skipped: 0, errors: [] });
    expect(stored.metadata).toMatchObject({ onlinePaidAmount: "1000" });
  });
});
