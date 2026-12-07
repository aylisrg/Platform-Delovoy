import { expect, it, vi } from "vitest";
import { populatedBusinessReport } from "../../../../e2e/fixtures/business-visual";
import { getBusinessOverview } from "../business-overview";

const mocks = vi.hoisted(() => ({ bookings: vi.fn(), resources: vi.fn(), report: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { booking: { findMany: mocks.bookings }, resource: { findMany: mocks.resources } } }));
vi.mock("../business-service", () => ({ getBusinessReport: mocks.report }));

it("uses the last closed Moscow month, ledger receipts and final prices for completed rentals", async () => {
  const now = new Date("2026-11-30T21:01:00Z");
  const booking = { resourceId: "gazebo", startTime: new Date("2026-11-12T08:00Z"), endTime: new Date("2026-11-12T10:00Z") };
  mocks.report.mockResolvedValue(populatedBusinessReport);
  mocks.bookings.mockResolvedValue([
    { ...booking, metadata: { totalPrice: "1050.99" } }, { ...booking, metadata: { totalPrice: 0 } },
    { ...booking, metadata: {} }, { ...booking, resourceId: "archived", metadata: null },
  ]);
  mocks.resources.mockResolvedValue([{ id: "gazebo", pricePerHour: 300 }]);
  const result = await getBusinessOverview("last-month", now);
  expect(mocks.report).toHaveBeenCalledWith({ from: "2026-11-01", to: "2026-11-30" }, now, false, "day");
  expect(mocks.bookings.mock.calls[0][0].where).toEqual({ moduleSlug: "gazebos", status: "COMPLETED", deletedAt: null, startTime: {
    gte: new Date("2026-10-31T21:00:00Z"), lt: new Date("2026-11-30T21:00:00Z"),
  } });
  expect(result.gazeboRevenue).toEqual({ amount: 1650.99, completed: 4, estimated: 1, unpriced: 1 });
  expect(result.totals).toEqual(populatedBusinessReport.totals);
  expect(result.directions.map(d => d.count)).toEqual([24, 78, 47]);
  expect(result.days[0]).toMatchObject({ bookings: 14, orders: 7 });
});
