import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockRateLimit = vi.fn();
vi.mock("@/lib/rate-limit", () => ({ rateLimit: (...args: unknown[]) => mockRateLimit(...args) }));

const mockGetAvailability = vi.fn();
vi.mock("@/modules/gazebos/service", () => ({
  getAvailability: (...args: unknown[]) => mockGetAvailability(...args),
}));

import { GET } from "../route";

const request = (query: string) =>
  new NextRequest(`http://localhost/api/gazebos/availability?${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  mockRateLimit.mockResolvedValue(null);
  mockGetAvailability.mockResolvedValue([]);
});

describe("GET /api/gazebos/availability", () => {
  it("отдаёт доступность на дату", async () => {
    const res = await GET(request("date=2030-06-15"));

    expect(res.status).toBe(200);
    expect(mockGetAvailability).toHaveBeenCalledWith("2030-06-15", undefined);
  });

  it("превышен лимит запросов — 429 без похода в БД", async () => {
    mockRateLimit.mockResolvedValue(Response.json({ success: false }, { status: 429 }));

    const res = await GET(request("date=2030-06-15"));

    expect(res.status).toBe(429);
    expect(mockRateLimit).toHaveBeenCalledWith(expect.any(NextRequest), "public");
    expect(mockGetAvailability).not.toHaveBeenCalled();
  });

  it("мусорную дату отклоняет валидацией", async () => {
    const res = await GET(request("date=15.06.2030"));

    expect(res.status).toBe(422);
    expect(mockGetAvailability).not.toHaveBeenCalled();
  });
});
