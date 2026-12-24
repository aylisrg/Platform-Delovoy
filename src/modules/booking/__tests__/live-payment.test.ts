import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirst = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: { payment: { findFirst: (...args: unknown[]) => mockFindFirst(...args) } },
}));

import { findLiveBookingPayment } from "../live-payment";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("findLiveBookingPayment", () => {
  it("ищет только ожидающий непросроченный платёж этой брони со ссылкой", async () => {
    mockFindFirst.mockResolvedValue({ id: "pay-1", confirmationUrl: "https://pay", amount: "500.00" });

    const live = await findLiveBookingPayment("bk-1", 500);

    expect(live).toEqual({ id: "pay-1", confirmationUrl: "https://pay", amount: 500 });
    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          subjectType: "BOOKING",
          subjectId: "bk-1",
          status: "PENDING",
          amount: 500,
          confirmationUrl: { not: null },
          OR: [{ expiresAt: null }, { expiresAt: { gt: expect.any(Date) } }],
        },
      })
    );
  });

  it("нет подходящего платежа — null", async () => {
    mockFindFirst.mockResolvedValue(null);

    expect(await findLiveBookingPayment("bk-1", { lte: 500 })).toBeNull();
  });
});
