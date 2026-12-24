import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    booking: { findFirst: vi.fn() },
    resource: { findUnique: vi.fn().mockResolvedValue(null) },
    order: { findMany: vi.fn().mockResolvedValue([]) },
    financialTransaction: { findFirst: vi.fn().mockResolvedValue({ id: "tx-checkout" }) },
    subscriptionTransaction: { findFirst: vi.fn().mockResolvedValue(null) },
  },
}));
vi.mock("@/modules/notifications/queue", () => ({ enqueueNotification: vi.fn() }));

const mockSummaries = vi.fn();
vi.mock("@/modules/payments/service", () => ({
  getBookingPaymentSummaries: (...args: unknown[]) => mockSummaries(...args),
}));

import { prisma } from "@/lib/db";
import { getSessionDetail } from "../service";

const session = (overrides: Record<string, unknown> = {}) => ({
  id: "bk-1",
  moduleSlug: "ps-park",
  resourceId: "t-1",
  userId: null,
  status: "COMPLETED",
  date: new Date("2026-08-13T00:00:00.000Z"),
  startTime: new Date("2026-08-13T12:00:00.000Z"),
  endTime: new Date("2026-08-13T14:00:00.000Z"),
  clientName: "Иван",
  clientPhone: "+79990000000",
  cashAmount: null,
  cardAmount: null,
  metadata: {},
  ...overrides,
});

beforeEach(() => {
  mockSummaries.mockReset().mockResolvedValue(new Map());
});

describe("getSessionDetail — оплата в карточке сессии", () => {
  it("предоплата на месте видна, а не показана как «бесплатно»", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      session({ metadata: { prepaidCashAmount: "500.00", prepaidCardAmount: "300.00" } }) as never
    );

    const detail = await getSessionDetail("bk-1");

    expect(detail?.payment).toMatchObject({
      method: "MIXED",
      cashAmount: 500,
      cardAmount: 300,
      totalAmount: 800,
    });
  });

  it("итог складывает доплату при завершении, предоплату и онлайн", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      session({ cashAmount: 200, metadata: { prepaidCashAmount: "500.00" } }) as never
    );
    mockSummaries.mockResolvedValue(
      new Map([["bk-1", { status: "PAID", amount: 300, refundedAmount: 0, paidAt: null }]])
    );

    const detail = await getSessionDetail("bk-1");

    expect(detail?.payment).toMatchObject({ cashAmount: 700, cardAmount: 0, totalAmount: 1000 });
  });

  it("ссылается на проводку чекаута, а не на более раннюю предоплату", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(session({ cashAmount: 200 }) as never);

    await getSessionDetail("bk-1");

    expect(prisma.financialTransaction.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: { createdAt: "desc" } })
    );
  });
});
