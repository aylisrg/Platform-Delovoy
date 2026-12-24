import { describe, it, expect, vi, beforeEach } from "vitest";

const { upsertMock, itemUpdateMock, avitoFetchMock } = vi.hoisted(() => ({
  upsertMock: vi.fn(),
  itemUpdateMock: vi.fn(),
  avitoFetchMock: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  prisma: { avitoItemStatsSnapshot: { upsert: upsertMock }, avitoItem: { update: itemUpdateMock } },
}));
vi.mock("../client", () => ({ avitoFetch: avitoFetchMock, isAvitoCredentialsConfigured: () => true }));

import { fetchItemStatsFromAvito, isSnapshotStale, periodRange, refreshItemSnapshot } from "../items";

const VIEWS = { result: { items: [{ stats: [{ views: 100, uniqViews: 80, contacts: 5, favorites: 2 }] }] } };
const answer = (views: unknown, calls: unknown) =>
  avitoFetchMock.mockImplementation(async (path: string) => {
    const value = path.startsWith("/stats/") ? views : calls;
    if (value instanceof Error) throw value;
    return value;
  });

describe("refreshItemSnapshot", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    upsertMock.mockResolvedValue({ id: "snap" });
  });

  it("Авито не ответил — прежний снимок не затирается нулями, ошибка сохранена", async () => {
    answer(new Error("HTTP 500"), new Error("HTTP 500"));
    await expect(refreshItemSnapshot("db", "42", "7d")).rejects.toThrow("HTTP 500");
    expect(upsertMock).not.toHaveBeenCalled();
    expect(itemUpdateMock).toHaveBeenCalledWith({
      where: { id: "db" },
      data: { lastSyncError: expect.stringContaining("HTTP 500") },
    });
  });

  it("не ответили только звонки — просмотры обновлены, прежние звонки остались", async () => {
    answer(VIEWS, new Error("HTTP 403"));
    await refreshItemSnapshot("db", "42", "7d");
    const { update } = upsertMock.mock.calls[0][0];
    expect(update).toMatchObject({ views: 100, contacts: 5 });
    expect(update).not.toHaveProperty("calls");
    expect(itemUpdateMock.mock.calls[0][0].data.lastSyncError).toBe("HTTP 403");
  });

  it("полный ответ записан целиком, ошибка снята", async () => {
    answer(VIEWS, { result: { totalCalls: 7, missedCalls: 1 } });
    await refreshItemSnapshot("db", "42", "7d");
    expect(upsertMock.mock.calls[0][0].update).toMatchObject({ views: 100, calls: 7, missedCalls: 1 });
    expect(itemUpdateMock.mock.calls[0][0].data.lastSyncError).toBeNull();
  });

  it("прямой запрос без статистики просмотров бросает, а не возвращает нули", async () => {
    answer(new Error("HTTP 500"), {});
    await expect(fetchItemStatsFromAvito("42", new Date(), new Date())).rejects.toThrow("HTTP 500");
  });
});

describe("periodRange", () => {
  it("7d returns 7-day window ending today", () => {
    const now = new Date("2026-04-28T12:00:00Z");
    const { dateFrom, dateTo } = periodRange("7d", now);
    expect(dateTo.getUTCFullYear()).toBe(2026);
    expect(dateTo.getUTCMonth()).toBe(3); // April
    expect(dateTo.getUTCDate()).toBe(28);
    // 7 days back inclusive — Apr 22.
    expect(dateFrom.getUTCDate()).toBe(22);
    expect(dateFrom.getUTCHours()).toBe(0);
    expect(dateTo.getUTCHours()).toBe(23);
  });

  it("30d returns 30-day window", () => {
    const now = new Date("2026-04-28T00:00:00Z");
    const { dateFrom, dateTo } = periodRange("30d", now);
    const diffDays = Math.round((dateTo.getTime() - dateFrom.getTime()) / 86_400_000);
    expect(diffDays).toBe(30); // ~29 days 23:59:59.999 → rounds to 30
  });
});

describe("isSnapshotStale", () => {
  it("null is stale", () => {
    expect(isSnapshotStale(null)).toBe(true);
  });

  it("very recent is fresh", () => {
    expect(isSnapshotStale(new Date(Date.now() - 60_000))).toBe(false);
  });

  it("older than 30 minutes is stale", () => {
    expect(isSnapshotStale(new Date(Date.now() - 31 * 60_000))).toBe(true);
  });
});
