import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockAuth = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => mockAuth() }));

const mockRequireAdminSection = vi.fn();
vi.mock("@/lib/api-response", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api-response")>("@/lib/api-response");
  return {
    ...actual,
    requireAdminSection: (...args: unknown[]) => mockRequireAdminSection(...args),
  };
});

const mockAction = vi.fn();
vi.mock("@/modules/ps-park/service", async () => {
  const actual = await vi.importActual<typeof import("@/modules/ps-park/service")>(
    "@/modules/ps-park/service"
  );
  return {
    PSBookingError: actual.PSBookingError,
    checkInBooking: (...args: unknown[]) => mockAction(...args),
  };
});

vi.mock("@/lib/logger", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {} }));

import { POST } from "../route";
import { PSBookingError } from "@/modules/ps-park/service";

const params = Promise.resolve({ id: "bk-1" });
const request = () =>
  new NextRequest("http://localhost/api/ps-park/bookings/bk-1/checkin", { method: "POST" });

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.mockResolvedValue({ user: { id: "mgr-1", role: "MANAGER" } });
  mockRequireAdminSection.mockResolvedValue(null);
});

describe("POST /api/ps-park/bookings/:id/checkin", () => {
  it("меняет статус от имени администратора", async () => {
    mockAction.mockResolvedValue({ id: "bk-1" });

    const res = await POST(request(), { params });

    expect(res.status).toBe(200);
    expect(mockAction.mock.calls[0][0]).toBe("bk-1");
  });

  it("бронь изменилась параллельно — 409", async () => {
    mockAction.mockRejectedValue(new PSBookingError("BOOKING_CHANGED", "Бронь уже изменена"));

    const res = await POST(request(), { params });

    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("BOOKING_CHANGED");
  });
});
