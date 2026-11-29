import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/redis", () => ({ redis: {}, redisAvailable: false }));

const mockModuleCount = vi.fn();
const mockBookingCount = vi.fn();
const mockOrderCount = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: {
    module: { count: (...args: unknown[]) => mockModuleCount(...args) },
    booking: { count: (...args: unknown[]) => mockBookingCount(...args) },
    order: { count: (...args: unknown[]) => mockOrderCount(...args) },
  },
}));

import { getDashboardStats } from "../service";

beforeEach(() => {
  vi.clearAllMocks();
  mockModuleCount.mockResolvedValue(0);
  mockBookingCount.mockResolvedValue(0);
  mockOrderCount.mockResolvedValue(0);
});

describe("getDashboardStats", () => {
  it("возвращает агрегированную статистику", async () => {
    mockModuleCount.mockResolvedValueOnce(5).mockResolvedValueOnce(8);
    mockBookingCount.mockResolvedValueOnce(3).mockResolvedValueOnce(2);
    mockOrderCount.mockResolvedValueOnce(7);

    const stats = await getDashboardStats(["modules", "gazebos", "ps-park", "cafe"]);

    expect(stats).toEqual({
      activeModules: 5,
      totalModules: 8,
      bookingsToday: 5,
      gazeboBookingsToday: 3,
      psParkBookingsToday: 2,
      ordersToday: 7,
    });
  });

  it("исключает soft-deleted брони из bookingsToday (issue #660, тот же баг что #489/#557/#620/#650)", async () => {
    await getDashboardStats(["modules", "gazebos", "ps-park", "cafe"]);

    expect(mockBookingCount).toHaveBeenCalledTimes(2);
    for (const call of mockBookingCount.mock.calls) {
      expect(call[0]).toEqual(
        expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) })
      );
    }
  });

  it("исключает soft-deleted заказы из ordersToday (issue #650, тот же баг что #489/#557/#620)", async () => {
    await getDashboardStats(["modules", "gazebos", "ps-park", "cafe"]);

    expect(mockOrderCount).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) })
    );
  });

  it("отличает ошибку БД от нулевых показателей", async () => {
    mockOrderCount.mockRejectedValueOnce(new Error("db down"));

    const stats = await getDashboardStats(["modules", "gazebos", "ps-park", "cafe"]);

    expect(stats).toBeNull();
  });
});

it("считает календарные брони и заказы в московские сутки, включая границу года", async () => {
  await getDashboardStats(["gazebos", "cafe"], new Date("2026-12-31T21:01:00Z"));
  expect(mockBookingCount).toHaveBeenCalledWith({ where: {
    moduleSlug: "gazebos", date: { gte: new Date("2027-01-01T00:00:00Z"), lt: new Date("2027-01-02T00:00:00Z") },
    status: { not: "CANCELLED" }, deletedAt: null,
  } });
  expect(mockOrderCount).toHaveBeenCalledWith({ where: {
    createdAt: { gte: new Date("2026-12-31T21:00:00Z"), lt: new Date("2027-01-01T21:00:00Z") },
    status: { not: "CANCELLED" }, deletedAt: null,
  } });
});

it("не запрашивает показатели недоступных разделов", async () => {
  mockOrderCount.mockResolvedValue(7);
  const stats = await getDashboardStats(["dashboard", "cafe"]);
  expect(mockModuleCount).not.toHaveBeenCalled();
  expect(mockBookingCount).not.toHaveBeenCalled();
  expect(stats).toMatchObject({ activeModules: null, totalModules: null, gazeboBookingsToday: null, psParkBookingsToday: null, ordersToday: 7 });
});
