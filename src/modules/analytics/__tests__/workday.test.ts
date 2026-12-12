import { beforeEach, expect, it, vi } from "vitest";
vi.mock("@/lib/redis", () => ({ redis: {}, redisAvailable: false }));
const mocks = vi.hoisted(() => ({
  bookings: vi.fn(),
  orders: vi.fn(),
  tasks: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: {
    booking: { findMany: mocks.bookings },
    order: { findMany: mocks.orders },
    task: { findMany: mocks.tasks },
  },
}));
import { getWorkday } from "../service";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.bookings.mockResolvedValue([]);
  mocks.orders.mockResolvedValue([]);
  mocks.tasks.mockResolvedValue([]);
});
it("does not query unauthorized sections", async () => {
  const result = await getWorkday(["dashboard", "cafe"], "cook", "MANAGER");
  expect(mocks.bookings).not.toHaveBeenCalled();
  expect(mocks.tasks).not.toHaveBeenCalled();
  expect(result.pending).toBeNull();
  expect(result.orders).toEqual([]);
});
it("uses Moscow day boundaries and includes unfinished visits from earlier days", async () => {
  await getWorkday(
    ["gazebos"],
    "manager",
    "MANAGER",
    new Date("2026-12-31T21:30:00Z"),
  );
  expect(mocks.bookings.mock.calls[1][0].where).toMatchObject({
    moduleSlug: { in: ["gazebos"] },
    deletedAt: null,
    startTime: {
      gte: new Date("2026-12-31T21:00:00Z"),
      lt: new Date("2027-01-01T21:00:00Z"),
    },
  });
  expect(mocks.bookings.mock.calls[2][0].where).toEqual({
    moduleSlug: { in: ["gazebos"] },
    deletedAt: null,
    status: "CHECKED_IN",
  });
});
it("limits managers' tasks to their participation and isolates a queue failure", async () => {
  mocks.orders.mockRejectedValueOnce(new Error("db"));
  const result = await getWorkday(["tasks", "cafe"], "manager", "MANAGER");
  expect(mocks.tasks.mock.calls[0][0].where.OR).toEqual([
    { reporterUserId: "manager" },
    { assignees: { some: { userId: "manager" } } },
  ]);
  expect(result.orders).toBeUndefined();
  expect(result.tasks).toEqual([]);
});
