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

const mockUpdateBookingStatus = vi.fn();
const mockCancelBooking = vi.fn();
const mockRescheduleBooking = vi.fn();
const mockSoftDeleteBooking = vi.fn();
vi.mock("@/modules/gazebos/service", async () => {
  const actual = await vi.importActual<typeof import("@/modules/gazebos/service")>(
    "@/modules/gazebos/service"
  );
  return {
    BookingError: actual.BookingError,
    getBooking: vi.fn(),
    updateBookingStatus: (...args: unknown[]) => mockUpdateBookingStatus(...args),
    cancelBooking: (...args: unknown[]) => mockCancelBooking(...args),
    rescheduleBooking: (...args: unknown[]) => mockRescheduleBooking(...args),
    softDeleteBooking: (...args: unknown[]) => mockSoftDeleteBooking(...args),
  };
});

vi.mock("@/lib/logger", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/deletion", () => ({
  authorizeSuperadminDeletion: vi.fn(),
  logDeletion: vi.fn(),
}));
vi.mock("@/modules/notifications/queue", () => ({ enqueueNotification: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: { resource: { findUnique: vi.fn().mockResolvedValue({ name: "Беседка №1" }) } },
}));

import { DELETE, GET, PATCH } from "../route";
import { BookingError, getBooking as mockGetBooking } from "@/modules/gazebos/service";
import { authorizeSuperadminDeletion } from "@/lib/deletion";

const params = Promise.resolve({ id: "bk-1" });

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/gazebos/bookings/bk-1", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.mockResolvedValue({ user: { id: "mgr-1", role: "MANAGER" } });
  mockRequireAdminSection.mockResolvedValue(null);
  mockUpdateBookingStatus.mockResolvedValue({ id: "bk-1", status: "COMPLETED", metadata: null });
  mockCancelBooking.mockResolvedValue({
    penaltyRequired: false,
    booking: { id: "bk-1", status: "CANCELLED", metadata: null },
  });
});

// #560: GET had no role check at all — any authenticated session, including
// plain USER, could pull a single booking's PII.
describe("GET /api/gazebos/bookings/:id", () => {
  function makeGetRequest() {
    return new NextRequest("http://localhost/api/gazebos/bookings/bk-1");
  }

  it("returns the booking for a MANAGER session with section access", async () => {
    vi.mocked(mockGetBooking).mockResolvedValue({ id: "bk-1", status: "CONFIRMED" } as never);

    const res = await GET(makeGetRequest(), { params });
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.data.id).toBe("bk-1");
  });

  it("rejects an unauthenticated request", async () => {
    mockAuth.mockResolvedValue(null);

    const res = await GET(makeGetRequest(), { params });

    expect(res.status).toBe(401);
    expect(mockGetBooking).not.toHaveBeenCalled();
  });

  it("rejects a USER-role session", async () => {
    mockAuth.mockResolvedValue({ user: { id: "user-1", role: "USER" } });

    const res = await GET(makeGetRequest(), { params });

    expect(res.status).toBe(403);
    expect(mockGetBooking).not.toHaveBeenCalled();
  });

  it("respects requireAdminSection denial", async () => {
    mockRequireAdminSection.mockResolvedValue(
      Response.json({ success: false, error: { code: "FORBIDDEN", message: "Нет доступа" } }, { status: 403 })
    );

    const res = await GET(makeGetRequest(), { params });

    expect(res.status).toBe(403);
    expect(mockGetBooking).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/gazebos/bookings/:id — валидация тела (#432)", () => {
  // Ядро бага: 2000 нал / −1000 карта при счёте 1000 проходило гейт
  // PAYMENT_REQUIRED (сумма сходится) и уезжало в FinancialTransaction,
  // искажая сверку смены.
  it("отдаёт 422 на отрицательный cardAmount и не трогает сервис", async () => {
    const res = await PATCH(
      makeRequest({ status: "COMPLETED", cashAmount: 2000, cardAmount: -1000 }),
      { params }
    );
    const body = await res.json();

    expect(res.status).toBe(422);
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(mockUpdateBookingStatus).not.toHaveBeenCalled();
  });

  it("отдаёт 422 на отрицательный cashAmount", async () => {
    const res = await PATCH(
      makeRequest({ status: "COMPLETED", cashAmount: -500, cardAmount: 1500 }),
      { params }
    );

    expect(res.status).toBe(422);
    expect(mockUpdateBookingStatus).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: "PAID" }, "статуса нет в enum"],
    [{ status: 42 }, "статус не строка"],
    [{ status: "COMPLETED", reason: "x".repeat(501) }, "reason длиннее 500"],
    [{ status: "COMPLETED", cashAmount: "1000" }, "сумма строкой"],
    [{ status: "COMPLETED", cashAmount: 10_000_001 }, "сумма выше потолка"],
  ] as [Record<string, unknown>, string][])("отдаёт 422: %s", async (body, _case) => {
    const res = await PATCH(makeRequest(body), { params });

    expect(res.status).toBe(422);
    expect(mockUpdateBookingStatus).not.toHaveBeenCalled();
  });

  it("отдаёт 422 на не-JSON тело, а не 500", async () => {
    const res = await PATCH(makeRequest("не json"), { params });

    expect(res.status).toBe(422);
  });

  it("пропускает валидную разбивку в сервис", async () => {
    const res = await PATCH(
      makeRequest({ status: "COMPLETED", cashAmount: 600, cardAmount: 400 }),
      { params }
    );

    expect(res.status).toBe(200);
    expect(mockUpdateBookingStatus).toHaveBeenCalledWith(
      "bk-1",
      "COMPLETED",
      "mgr-1",
      undefined,
      600,
      400,
      undefined
    );
  });

  // nullish, а не строгий optional: клиенты присылают «нет суммы» и как
  // пропуск ключа, и как null — 422 здесь ломал бы завершение брони.
  it("принимает null в суммах и причине, передавая undefined в сервис", async () => {
    const res = await PATCH(
      makeRequest({ status: "CONFIRMED", cashAmount: null, cardAmount: null, reason: null }),
      { params }
    );

    expect(res.status).toBe(200);
    expect(mockUpdateBookingStatus).toHaveBeenCalledWith(
      "bk-1",
      "CONFIRMED",
      "mgr-1",
      undefined,
      undefined,
      undefined,
      undefined
    );
  });

  it("не считает discountPercent=0 скидкой и завершает бронь без неё", async () => {
    const res = await PATCH(
      makeRequest({ status: "COMPLETED", cashAmount: 1000, cardAmount: 0, discountPercent: 0 }),
      { params }
    );

    expect(res.status).toBe(200);
    expect(mockUpdateBookingStatus).toHaveBeenCalledWith(
      "bk-1",
      "COMPLETED",
      "mgr-1",
      undefined,
      1000,
      0,
      undefined
    );
  });

  it("режим правки брони (без status) по-прежнему идёт в rescheduleBooking", async () => {
    mockRescheduleBooking.mockResolvedValue({ id: "bk-1" });

    const res = await PATCH(makeRequest({ startTime: "10:00", endTime: "12:00" }), { params });

    expect(res.status).toBe(200);
    expect(mockRescheduleBooking).toHaveBeenCalled();
    expect(mockUpdateBookingStatus).not.toHaveBeenCalled();
  });

  it("USER не может менять чужой статус, но отменяет свою бронь", async () => {
    mockAuth.mockResolvedValue({ user: { id: "user-1", role: "USER" } });

    const forbidden = await PATCH(makeRequest({ status: "COMPLETED" }), { params });
    expect(forbidden.status).toBe(403);

    const cancelled = await PATCH(makeRequest({ status: "CANCELLED" }), { params });
    expect(cancelled.status).toBe(200);
    expect(mockCancelBooking).toHaveBeenCalledWith("bk-1", "user-1", undefined, false);
  });

  it("отдаёт 401 без сессии", async () => {
    mockAuth.mockResolvedValue(null);

    const res = await PATCH(makeRequest({ status: "COMPLETED" }), { params });

    expect(res.status).toBe(401);
    expect(mockUpdateBookingStatus).not.toHaveBeenCalled();
  });
});

describe("PATCH /api/gazebos/bookings/:id — коды ответа сервиса", () => {
  it.each([
    ["BOOKING_CHANGED", 409],
    ["PAYMENT_EXCEEDS_BILL", 422],
  ])("%s → %i", async (code, status) => {
    mockUpdateBookingStatus.mockRejectedValue(new BookingError(code, "причина"));

    const res = await PATCH(makeRequest({ status: "COMPLETED", cashAmount: 100 }), { params });

    expect(res.status).toBe(status);
    expect((await res.json()).error).toMatchObject({ code, message: "причина" });
  });
});

describe("DELETE /api/gazebos/bookings/:id", () => {
  const request = () =>
    new NextRequest("http://localhost/api/gazebos/bookings/bk-1", { method: "DELETE" });

  beforeEach(() => {
    vi.mocked(authorizeSuperadminDeletion).mockResolvedValue({
      ok: true,
      actor: { id: "su-1" },
    } as never);
    vi.mocked(mockGetBooking).mockResolvedValue({
      id: "bk-1",
      status: "CONFIRMED",
      resourceId: "res-1",
      date: new Date("2030-06-15T00:00:00.000Z"),
      startTime: new Date("2030-06-15T09:00:00.000Z"),
      endTime: new Date("2030-06-15T13:00:00.000Z"),
    } as never);
  });

  it("удаляет через сервис — он возвращает товары на склад", async () => {
    mockSoftDeleteBooking.mockResolvedValue({ id: "bk-1" });

    const res = await DELETE(request(), { params });

    expect(res.status).toBe(200);
    expect(mockSoftDeleteBooking).toHaveBeenCalledWith("bk-1", "su-1");
  });

  it("бронь изменилась параллельно — 409", async () => {
    mockSoftDeleteBooking.mockRejectedValue(new BookingError("BOOKING_CHANGED", "Бронь уже изменена"));

    const res = await DELETE(request(), { params });

    expect(res.status).toBe(409);
  });
});
