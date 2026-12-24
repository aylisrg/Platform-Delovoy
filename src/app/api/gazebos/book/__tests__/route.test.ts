import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockAuth = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => mockAuth() }));

const mockLogAudit = vi.fn();
const mockLogInfo = vi.fn();
vi.mock("@/lib/logger", () => ({
  logAudit: (...args: unknown[]) => mockLogAudit(...args),
  log: { info: (...args: unknown[]) => mockLogInfo(...args) },
}));

const mockProductEventCreate = vi.fn();
vi.mock("@/lib/db", () => ({
  prisma: { productEvent: { create: (...args: unknown[]) => mockProductEventCreate(...args) } },
}));
vi.mock("@/lib/redis", () => ({ redis: { set: vi.fn() }, redisAvailable: false }));

const mockRateLimit = vi.fn();
vi.mock("@/lib/rate-limit", () => ({ rateLimit: (...args: unknown[]) => mockRateLimit(...args) }));

const mockTrackServerGoal = vi.fn();
vi.mock("@/lib/metrika-server", () => ({
  trackServerGoal: (...args: unknown[]) => mockTrackServerGoal(...args),
}));

const mockCreateBooking = vi.fn();
vi.mock("@/modules/gazebos/service", async () => {
  const actual = await vi.importActual<typeof import("@/modules/gazebos/service")>(
    "@/modules/gazebos/service"
  );
  return {
    ...actual,
    createBooking: (...args: unknown[]) => mockCreateBooking(...args),
  };
});

import { POST } from "../route";
import { BookingError } from "@/modules/gazebos/service";
import { InventoryError } from "@/modules/inventory/service";

function makeRequest(body: unknown) {
  return new NextRequest("http://localhost/api/gazebos/book", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const validBody = {
  resourceId: "res-1",
  date: "2026-06-15",
  startTime: "10:00",
  endTime: "12:00",
  acceptOffer: true,
  offerVersionSlug: "v1",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRateLimit.mockResolvedValue(null);
  mockAuth.mockResolvedValue({ user: { id: "user-1", role: "USER" } });
  mockCreateBooking.mockResolvedValue({ id: "bk-1", metadata: {}, manageToken: "raw-token" });
  mockProductEventCreate.mockRejectedValue(new Error("db down"));
});

describe("POST /api/gazebos/book", () => {
  it("создаёт бронь авторизованному пользователю", async () => {
    const res = await POST(makeRequest(validBody));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.success).toBe(true);
    expect(mockCreateBooking).toHaveBeenCalledWith(
      "user-1",
      expect.objectContaining({ resourceId: "res-1" }),
      expect.any(Object)
    );
    expect(mockLogAudit).toHaveBeenCalledWith("user-1", "booking.create", "Booking", "bk-1", expect.any(Object));
    expect(mockLogInfo).not.toHaveBeenCalled();
  });

  it("превышен лимит запросов — 429, бронь не создаётся", async () => {
    mockRateLimit.mockResolvedValue(Response.json({ success: false }, { status: 429 }));

    const res = await POST(makeRequest(validBody));

    expect(res.status).toBe(429);
    expect(mockRateLimit).toHaveBeenCalledWith(expect.any(NextRequest), "public");
    expect(mockCreateBooking).not.toHaveBeenCalled();
  });

  it("передаёт в Метрику сумму брони — сервис хранит её строкой", async () => {
    mockCreateBooking.mockResolvedValue({ id: "bk-1", metadata: { totalPrice: "8800.50" } });

    await POST(makeRequest(validBody));

    expect(mockTrackServerGoal).toHaveBeenCalledWith(expect.objectContaining({ price: 8800.5 }));
  });

  it("гостевое бронирование с именем и телефоном — без сессии", async () => {
    mockAuth.mockResolvedValue(null);

    const res = await POST(makeRequest({ ...validBody, guestName: "Иван", guestPhone: "+79001234567" }));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.success).toBe(true);
    expect(mockCreateBooking).toHaveBeenCalledWith(
      null,
      expect.objectContaining({ guestName: "Иван" }),
      expect.any(Object)
    );
    // Гостевые брони не привязаны к User — в AuditLog не попадают, только SystemEvent info.
    expect(mockLogAudit).not.toHaveBeenCalled();
    expect(mockLogInfo).toHaveBeenCalledWith("gazebos", "Guest booking created", expect.any(Object));
  });

  it("гостевое бронирование без контактов — 400 GUEST_CONTACTS_REQUIRED, сервис не вызван", async () => {
    mockAuth.mockResolvedValue(null);

    const res = await POST(makeRequest(validBody));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("GUEST_CONTACTS_REQUIRED");
    expect(mockCreateBooking).not.toHaveBeenCalled();
  });

  it("гостевое бронирование с телефоном, но без имени — тоже 400", async () => {
    mockAuth.mockResolvedValue(null);

    const res = await POST(makeRequest({ ...validBody, guestPhone: "+79001234567" }));

    expect(res.status).toBe(400);
    expect(mockCreateBooking).not.toHaveBeenCalled();
  });

  it("отклоняет тело без resourceId — 422, сервис не вызван", async () => {
    const { resourceId: _resourceId, ...rest } = validBody;
    const res = await POST(makeRequest(rest));

    expect(res.status).toBe(422);
    expect(mockCreateBooking).not.toHaveBeenCalled();
  });

  it("отклоняет startTime >= endTime — 422 (refine-проверка схемы)", async () => {
    const res = await POST(makeRequest({ ...validBody, startTime: "14:00", endTime: "12:00" }));

    expect(res.status).toBe(422);
    expect(mockCreateBooking).not.toHaveBeenCalled();
  });

  it("BOOKING_CONFLICT от сервиса — код и сообщение прокидываются как есть", async () => {
    mockCreateBooking.mockRejectedValue(new BookingError("BOOKING_CONFLICT", "Это время уже занято"));

    const res = await POST(makeRequest(validBody));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("BOOKING_CONFLICT");
  });

  it("InventoryError от сервиса — 400", async () => {
    mockCreateBooking.mockRejectedValue(new InventoryError("OUT_OF_STOCK", "Товара не хватает на складе"));

    const res = await POST(makeRequest(validBody));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("OUT_OF_STOCK");
  });

  it("неожиданная ошибка сервиса — 500, без утечки деталей", async () => {
    mockCreateBooking.mockRejectedValue(new Error("boom"));

    const res = await POST(makeRequest(validBody));
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body.error.code).toBe("INTERNAL_ERROR");
  });
});

describe("POST /api/gazebos/book — акцепт оферты", () => {
  function requestWithHeaders(body: unknown, headers: Record<string, string>) {
    return new NextRequest("http://localhost/api/gazebos/book", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }

  it("отклоняет бронь без отметки о согласии", async () => {
    const { acceptOffer: _omit, ...withoutAccept } = validBody;
    const res = await POST(makeRequest(withoutAccept));
    const body = await res.json();

    // apiValidationError → 422, как у всех схемных отказов в проекте.
    expect(res.status).toBe(422);
    expect(body.success).toBe(false);
    expect(mockCreateBooking).not.toHaveBeenCalled();
  });

  it("отклоняет явно снятую отметку", async () => {
    const res = await POST(makeRequest({ ...validBody, acceptOffer: false }));
    expect(res.status).toBe(422);
    expect(mockCreateBooking).not.toHaveBeenCalled();
  });

  it("берёт IP и user-agent из запроса, а не из тела", async () => {
    await POST(
      requestWithHeaders(
        { ...validBody, acceptedIp: "1.2.3.4", acceptedUserAgent: "подделка" },
        { "x-real-ip": "203.0.113.7", "user-agent": "Mozilla/5.0 (real)" }
      )
    );

    expect(mockCreateBooking).toHaveBeenCalledWith("user-1", expect.any(Object), {
      ip: "203.0.113.7",
      userAgent: "Mozilla/5.0 (real)",
    });
  });

  it("не отдаёт наружу сырой токен управления бронью", async () => {
    const res = await POST(makeRequest(validBody));
    const body = await res.json();

    expect(body.success).toBe(true);
    expect(body.data.manageToken).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("raw-token");
  });

  it("сбой записи в ProductEvent (БД недоступна) не ломает ответ брони — fire-and-forget (AC-1.6)", async () => {
    const res = await POST(makeRequest(validBody));
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.success).toBe(true);
    expect(mockProductEventCreate).toHaveBeenCalledOnce();
  });
});
