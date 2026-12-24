import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Общий мок advisory-блокировки слота: hoisted, чтобы на него можно было
// ассертить из тестов (#429) — иначе он пересоздавался бы на каждую транзакцию.
const { txExecuteRaw } = vi.hoisted(() => ({
  txExecuteRaw: vi.fn().mockResolvedValue(1),
}));

vi.mock("@/modules/notifications/queue", () => ({
  enqueueNotification: vi.fn(),
}));


vi.mock("@/modules/inventory/service", () => ({
  validateAndSnapshotItems: vi.fn().mockResolvedValue({ snapshots: [], itemsTotal: 0 }),
  saleBookingItems: vi.fn().mockResolvedValue(undefined),
  returnBookingItems: vi.fn().mockResolvedValue(undefined),
}));

// Онлайн-оплата (YooKassa) в этих тестах не задействована: env-ключей нет,
// поэтому createBooking платёж не создаёт; автовозвраты мокируются как no-op.
vi.mock("@/modules/payments/service", () => ({
  createOnlinePayment: vi.fn(),
  autoRefundOnCancellation: vi.fn().mockResolvedValue({ refunded: false, reason: "no_payment" }),
}));

// createAdminBooking дедуплицирует гостя по E.164-телефону перед записью брони (#430).
vi.mock("@/modules/clients/service", () => ({
  upsertClientByPhone: vi.fn().mockResolvedValue({ id: "client-1" }),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    resource: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    booking: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      count: vi.fn(),
    },
    user: {
      findUnique: vi.fn(),
    },
    financialTransaction: {
      create: vi.fn(),
      aggregate: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
    module: {
      findUnique: vi.fn().mockResolvedValue({ config: { maxDiscountPercent: 30, minBookingHours: 4 } }),
    },
    offerVersion: {
      findFirst: vi.fn(),
    },
    payment: {
      findFirst: vi.fn(),
    },
    $transaction: vi.fn().mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      // Delegate tx calls to the top-level prisma mocks so existing assertions work
      const { prisma: p } = await import("@/lib/db");
      const tx = {
        booking: p.booking,
        user: p.user,
        resource: { findUnique: vi.fn().mockResolvedValue({ name: "Беседка №1" }) },
        auditLog: p.auditLog,
        financialTransaction: p.financialTransaction,
        inventoryTransaction: { create: vi.fn() },
        inventorySku: { update: vi.fn(), findUnique: vi.fn().mockResolvedValue({ stockQuantity: 100, isActive: true }) },
        // lockSlot() берёт advisory-блокировку слота первым стейтментом транзакции (#429)
        $executeRaw: txExecuteRaw,
      };
      return fn(tx);
    }),
  },
}));

import {
  createBooking,
  createBookingPayment,
  createAdminBooking,
  createResource,
  listResources,
  getResource,
  updateBookingStatus,
  cancelBooking,
  rescheduleBooking,
  rescheduleBookingByClient,
  checkInBooking,
  markNoShow,
  listBookings,
  getBooking,
  getAvailability,
  getTimeline,
  getAnalytics,
  listBookingsPaginated,
} from "@/modules/gazebos/service";
import { prisma } from "@/lib/db";
import { enqueueNotification } from "@/modules/notifications/queue";
import { createOnlinePayment } from "@/modules/payments/service";
import { PaymentError } from "@/modules/payments/types";
import { ACTIVE_BOOKING_STATUSES } from "@/modules/booking/state-machine";
import { upsertClientByPhone } from "@/modules/clients/service";

// Future date safe for all tests
const FUTURE_DATE = "2030-06-15";
const PAST_DATE = "2020-01-01";

const mockResource = (overrides = {}) => ({
  id: "resource-1",
  name: "Беседка №1",
  moduleSlug: "gazebos",
  isActive: true,
  capacity: 10,
  pricePerHour: 500,
  ...overrides,
});

const mockBooking = (overrides = {}) => ({
  id: "booking-1",
  userId: "user-1",
  resourceId: "resource-1",
  moduleSlug: "gazebos",
  status: "PENDING",
  date: new Date(FUTURE_DATE),
  startTime: new Date(`${FUTURE_DATE}T10:00:00`),
  endTime: new Date(`${FUTURE_DATE}T11:00:00`),
  metadata: {},
  ...overrides,
});

const validBookingInput = {
  resourceId: "resource-1",
  date: FUTURE_DATE,
  // 12:00–16:00, а не 10:00–14:00: createBooking теперь проверяет часы работы
  // (дефолт 11:00–22:00), и старая фикстура упиралась бы в OUTSIDE_WORKING_HOURS.
  startTime: "12:00",
  endTime: "16:00", // 4 hours — meets minimum
};

/** Действующая редакция оферты — её резолвит buildAcceptance(). */
const CURRENT_OFFER = {
  id: "ov-1",
  documentKey: "gazebos-offer",
  number: 1,
  slug: "v1",
  title: "Публичная оферта",
  body: "# ПУБЛИЧНАЯ ОФЕРТА\n",
  contentHash: "hash-v1",
  publishedAt: new Date("2026-08-21T00:00:00Z"),
  effectiveAt: new Date("2026-08-22T00:00:00Z"),
  isCurrent: true,
};

/** Ввод публичной веб-формы: там акцепт обязателен. */
const acceptedBookingInput = {
  ...validBookingInput,
  acceptOffer: true as const,
  offerVersionSlug: "v1",
  acceptMarketing: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  // clearAllMocks() чистит .mock.calls, но НЕ снятые через mockResolvedValue
  // реализации — без явного сброса тест, который настроил кастомный
  // Module.config (#434: openHour/closeHour), протекал бы в
  // следующие тесты файла, даже не относящиеся к нему.
  vi.mocked(prisma.module.findUnique).mockResolvedValue({
    config: { maxDiscountPercent: 30, minBookingHours: 4 },
  } as never);
});

// ===== createResource (issue #667) =====

describe("createResource", () => {
  it("создаёт ресурс с moduleSlug='gazebos' и переданными полями", async () => {
    vi.mocked(prisma.resource.create).mockResolvedValue(
      mockResource({ name: "Беседка №5", capacity: 12, pricePerHour: 700 }) as never
    );

    await createResource({ name: "Беседка №5", capacity: 12, pricePerHour: 700 });

    expect(prisma.resource.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        moduleSlug: "gazebos",
        name: "Беседка №5",
        capacity: 12,
        pricePerHour: 700,
      }),
    });
  });

  it("сериализует metadata через JSON round-trip перед записью", async () => {
    vi.mocked(prisma.resource.create).mockResolvedValue(mockResource() as never);

    await createResource({ name: "Беседка №6", metadata: { priceList: { weekdayHour: 500 } } });

    expect(prisma.resource.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        metadata: { priceList: { weekdayHour: 500 } },
      }),
    });
  });

  it("необязательные поля не передаются, если их нет во входе", async () => {
    vi.mocked(prisma.resource.create).mockResolvedValue(mockResource() as never);

    await createResource({ name: "Беседка №7" });

    expect(prisma.resource.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        moduleSlug: "gazebos",
        name: "Беседка №7",
        description: undefined,
        capacity: undefined,
        pricePerHour: undefined,
        metadata: undefined,
      }),
    });
  });

  it("возвращает то, что вернул prisma.resource.create", async () => {
    const created = mockResource({ id: "resource-new", name: "Беседка №8" });
    vi.mocked(prisma.resource.create).mockResolvedValue(created as never);

    const result = await createResource({ name: "Беседка №8" });

    expect(result).toEqual(created);
  });
});

describe("listResources / getResource", () => {
  it("listResources фильтрует deletedAt: null (issue #675)", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([]);

    await listResources(false);

    expect(prisma.resource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ moduleSlug: "gazebos", deletedAt: null }),
      })
    );
  });

  it("getResource фильтрует deletedAt: null (issue #675)", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);

    await getResource("resource-1");

    expect(prisma.resource.findFirst).toHaveBeenCalledWith({
      where: { id: "resource-1", moduleSlug: "gazebos", deletedAt: null },
    });
  });
});

// ===== createBooking =====

describe("createBooking", () => {
  it("creates booking when resource is available and input is valid", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null); // no conflict
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    const result = await createBooking("user-1", validBookingInput);

    expect(prisma.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user-1",
          resourceId: "resource-1",
          status: "PENDING",
          moduleSlug: "gazebos",
        }),
      })
    );
    expect(result).toBeDefined();
  });

  it("stores startTime/endTime as Moscow-local instants (TZ regression)", async () => {
    // Regression for the gazebos timezone bug: a booking for 12:00–16:00 Moscow
    // must be persisted as 09:00Z–13:00Z, independent of the server timezone.
    // Before the fix `new Date("2030-06-15T12:00:00")` on a UTC server stored
    // 12:00Z, so the admin timeline (rendered in Moscow TZ) showed it 3h late.
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    await createBooking("user-1", validBookingInput);

    expect(prisma.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          startTime: new Date("2030-06-15T09:00:00.000Z"),
          endTime: new Date("2030-06-15T13:00:00.000Z"),
        }),
      })
    );
  });

  it("throws RESOURCE_NOT_FOUND when resource does not exist or is inactive", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(null);

    await expect(createBooking("user-1", validBookingInput)).rejects.toMatchObject({
      code: "RESOURCE_NOT_FOUND",
    });
  });

  it("throws CAPACITY_EXCEEDED when guestCount exceeds capacity", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(
      mockResource({ capacity: 5 }) as never
    );

    await expect(
      createBooking("user-1", { ...validBookingInput, guestCount: 10 })
    ).rejects.toMatchObject({ code: "CAPACITY_EXCEEDED" });
  });

  it("throws DATE_IN_PAST for a past date", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);

    await expect(
      createBooking("user-1", { ...validBookingInput, date: PAST_DATE })
    ).rejects.toMatchObject({ code: "DATE_IN_PAST" });
  });

  it("throws DURATION_BELOW_MIN when booking is shorter than minBookingHours", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);

    await expect(
      createBooking("user-1", { ...validBookingInput, startTime: "12:00", endTime: "15:00" }) // 3h < 4h
    ).rejects.toMatchObject({ code: "DURATION_BELOW_MIN" });
  });

  it("accepts booking exactly at minBookingHours (4h)", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    await expect(
      createBooking("user-1", { ...validBookingInput, startTime: "12:00", endTime: "16:00" })
    ).resolves.toBeDefined();
  });

  it("throws BOOKING_CONFLICT when time slot is already taken", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(mockBooking() as never); // conflict exists

    await expect(createBooking("user-1", validBookingInput)).rejects.toMatchObject({
      code: "BOOKING_CONFLICT",
    });
  });

  it("stores guestCount and comment in metadata", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    await createBooking("user-1", {
      ...validBookingInput,
      guestCount: 4,
      comment: "День рождения",
    });

    expect(prisma.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.objectContaining({ guestCount: 4, comment: "День рождения" }),
        }),
      })
    );
  });

  // ===== Guest checkout =====

  it("creates guest booking when userId is null and contacts provided", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(
      mockBooking({ userId: null, clientName: "Иван", clientPhone: "+79001234567" }) as never
    );

    const result = await createBooking(null, {
      ...validBookingInput,
      guestName: "Иван",
      guestPhone: "+79001234567",
      email: "ivan@example.com",
    });

    expect(prisma.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: null,
          clientName: "Иван",
          clientPhone: "+79001234567",
        }),
      })
    );
    expect(result).toBeDefined();
  });

  it("throws GUEST_CONTACTS_REQUIRED when userId is null and contacts missing", async () => {
    await expect(createBooking(null, validBookingInput)).rejects.toMatchObject({
      code: "GUEST_CONTACTS_REQUIRED",
    });
  });

  it("does not write clientName/Phone when userId is set (authenticated path)", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    // Even if guest fields leak in from the client, authed path ignores them.
    await createBooking("user-1", {
      ...validBookingInput,
      guestName: "Иван",
      guestPhone: "+79001234567",
    });

    expect(prisma.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          userId: "user-1",
          clientName: null,
          clientPhone: null,
        }),
      })
    );
  });
});

// ===== updateBookingStatus =====

describe("updateBookingStatus", () => {
  it("transitions PENDING → CONFIRMED", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "PENDING" }) as never
    );
    vi.mocked(prisma.booking.update).mockResolvedValue(
      mockBooking({ status: "CONFIRMED" }) as never
    );

    await updateBookingStatus("booking-1", "CONFIRMED");

    expect(prisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { status: "CONFIRMED" } })
    );
  });

  it("transitions PENDING → CANCELLED", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "PENDING" }) as never
    );
    vi.mocked(prisma.booking.update).mockResolvedValue(
      mockBooking({ status: "CANCELLED" }) as never
    );

    await updateBookingStatus("booking-1", "CANCELLED");
    expect(prisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED" }) })
    );
  });

  it("менеджер отменяет неоплаченную бронь с сайта — персоналу не сообщается", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "PENDING", metadata: { paymentFlow: "online" } }) as never
    );
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking({ status: "CANCELLED" }) as never);

    await updateBookingStatus("booking-1", "CANCELLED");

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "booking.cancelled", staffAudience: "none" })
    );
  });

  it("подтверждение той же брони менеджером аудиторию не сужает", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "PENDING", metadata: { paymentFlow: "online" } }) as never
    );
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking({ status: "CONFIRMED" }) as never);

    await updateBookingStatus("booking-1", "CONFIRMED");

    const event = vi.mocked(enqueueNotification).mock.calls.at(-1)?.[0];
    expect(event?.type).toBe("booking.confirmed");
    expect(event).not.toHaveProperty("staffAudience");
  });

  it("transitions CONFIRMED → COMPLETED with zero totalBill (no metadata.totalPrice)", async () => {
    // No metadata.totalPrice → totalBill === 0 → payment gate passes without cash/card.
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "CONFIRMED" }) as never
    );
    vi.mocked(prisma.booking.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.booking.findUniqueOrThrow).mockResolvedValue(
      mockBooking({ status: "COMPLETED" }) as never
    );
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      name: "Менеджер",
      email: null,
    } as never);

    await updateBookingStatus("booking-1", "COMPLETED", "manager-1");
    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.booking.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: "booking-1",
          status: { in: ["CONFIRMED", "CHECKED_IN"] },
        }),
        data: expect.objectContaining({ status: "COMPLETED" }),
      })
    );
    expect(prisma.financialTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          moduleSlug: "gazebos",
          totalAmount: 0,
        }),
      })
    );
  });

  it("throws INVALID_STATUS_TRANSITION for CONFIRMED → PENDING", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "CONFIRMED" }) as never
    );

    await expect(updateBookingStatus("booking-1", "PENDING")).rejects.toMatchObject({
      code: "INVALID_STATUS_TRANSITION",
    });
  });

  it("throws INVALID_STATUS_TRANSITION for COMPLETED → CANCELLED (terminal)", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "COMPLETED" }) as never
    );

    await expect(updateBookingStatus("booking-1", "CANCELLED")).rejects.toMatchObject({
      code: "INVALID_STATUS_TRANSITION",
    });
  });

  it("throws BOOKING_NOT_FOUND when booking does not exist", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);

    await expect(updateBookingStatus("nonexistent", "CONFIRMED")).rejects.toMatchObject({
      code: "BOOKING_NOT_FOUND",
    });
  });
});

// ===== updateBookingStatus PAYMENT_REQUIRED gate (F3 ADR 2026-05-04) =====

describe("updateBookingStatus PAYMENT_REQUIRED gate", () => {
  function setupPayableBooking({ totalPrice = "1500.00" } = {}) {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({
        status: "CONFIRMED",
        metadata: { totalPrice },
      }) as never
    );
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      name: "Менеджер",
      email: null,
    } as never);
    vi.mocked(prisma.booking.updateMany).mockResolvedValue({ count: 1 } as never);
    vi.mocked(prisma.booking.findUniqueOrThrow).mockResolvedValue(
      mockBooking({ status: "COMPLETED" }) as never
    );
    vi.mocked(prisma.financialTransaction.create).mockResolvedValue({} as never);
    vi.mocked(prisma.auditLog.create).mockResolvedValue({} as never);
  }

  // T1 (AC-1): cash=0, card=0, totalBill=1500 → PAYMENT_REQUIRED
  it("throws PAYMENT_REQUIRED when cash=0, card=0, totalBill=1500", async () => {
    setupPayableBooking({ totalPrice: "1500.00" });

    await expect(
      updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 0, 0)
    ).rejects.toMatchObject({
      code: "PAYMENT_REQUIRED",
      metadata: { shortfall: 1500, totalBill: 1500, paid: 0 },
    });
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    expect(prisma.financialTransaction.create).not.toHaveBeenCalled();
  });

  // T2 (AC-2): partial → PAYMENT_REQUIRED with shortfall
  it("throws PAYMENT_REQUIRED on partial payment (cash=1000, card=0, totalBill=1500)", async () => {
    setupPayableBooking({ totalPrice: "1500.00" });

    await expect(
      updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 1000, 0)
    ).rejects.toMatchObject({
      code: "PAYMENT_REQUIRED",
      metadata: { shortfall: 500, totalBill: 1500, paid: 1000 },
    });
    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
  });

  // T3 (AC-3): cash + card === totalBill → success, FT created
  it("succeeds when cash + card === totalBill (cash=1000, card=500, totalBill=1500)", async () => {
    setupPayableBooking({ totalPrice: "1500.00" });

    await updateBookingStatus(
      "booking-1",
      "COMPLETED",
      "manager-1",
      undefined,
      1000,
      500
    );

    expect(prisma.booking.updateMany).toHaveBeenCalled();
    expect(prisma.financialTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          moduleSlug: "gazebos",
          type: "SESSION_PAYMENT",
          totalAmount: 1500,
          cashAmount: 1000,
          cardAmount: 500,
        }),
      })
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ action: "booking.complete" }),
      })
    );
  });

  // T4 (AC-4): 100% discount with reason → cash=0, card=0 OK
  it("succeeds with 100% discount and discountReason='permanent_client', no payment required", async () => {
    setupPayableBooking({ totalPrice: "1500.00" });
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { maxDiscountPercent: 100 },
    } as never);

    await updateBookingStatus(
      "booking-1",
      "COMPLETED",
      "manager-1",
      undefined,
      0,
      0,
      { discountPercent: 100, discountReason: "permanent_client" }
    );

    expect(prisma.financialTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalAmount: 0,
          cashAmount: 0,
          cardAmount: 0,
        }),
      })
    );
    // booking.complete + booking.discount_applied → 2 audit log writes
    expect(prisma.auditLog.create).toHaveBeenCalledTimes(2);
  });

  // T5 (AC-5): totalBill === 0 (no priceList, no totalPrice in metadata) → succeeds
  it("succeeds when totalBill === 0 (no priceList, no pricePerHour)", async () => {
    setupPayableBooking({ totalPrice: "0.00" });

    await updateBookingStatus(
      "booking-1",
      "COMPLETED",
      "manager-1",
      undefined,
      0,
      0
    );

    expect(prisma.financialTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalAmount: 0,
          cashAmount: 0,
          cardAmount: 0,
        }),
      })
    );
  });

  // T6 (AC-6): race condition → ALREADY_COMPLETED (after gate passes)
  it("throws ALREADY_COMPLETED when concurrent writer already completed (updateMany count=0)", async () => {
    setupPayableBooking({ totalPrice: "1500.00" });
    vi.mocked(prisma.booking.updateMany).mockResolvedValue({ count: 0 } as never);

    await expect(
      updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 1500, 0)
    ).rejects.toMatchObject({
      code: "ALREADY_COMPLETED",
    });
  });

  // T7: snapshot totalPrice is used, NOT recomputed from pricePerHour × hours
  it("uses metadata.totalPrice snapshot (NOT pricePerHour × hours)", async () => {
    // metadata.totalPrice=1800 (day rate), pricePerHour=500 × 4h = 2000.
    // Gate must use 1800, not 2000 — snapshot is source of truth.
    setupPayableBooking({ totalPrice: "1800.00" });

    await expect(
      updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 1800, 0)
    ).resolves.toBeDefined();

    expect(prisma.financialTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ totalAmount: 1800 }),
      })
    );
  });

  // T8: сумма сверх остатка — почти всегда счёт, принятый поверх предоплаты.
  // В кассу легло бы больше, чем получено (сдача в неё не попадает).
  it("отклоняет приём больше остатка к оплате (PAYMENT_EXCEEDS_BILL)", async () => {
    setupPayableBooking({ totalPrice: "1500.00" });

    await expect(
      updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 0, 2000)
    ).rejects.toMatchObject({ code: "PAYMENT_EXCEEDS_BILL", metadata: { due: 1500, paid: 2000 } });

    expect(prisma.booking.updateMany).not.toHaveBeenCalled();
    expect(prisma.financialTransaction.create).not.toHaveBeenCalled();
  });

  describe("старая бронь без снимка цены (metadata.totalPrice)", () => {
    // Карточка показывает для неё «часы × ставка»: 4 ч × 500 = 2000.
    const setupLegacy = (metadata: Record<string, unknown> | null) => {
      setupPayableBooking();
      vi.mocked(prisma.booking.findFirst).mockResolvedValue(
        mockBooking({
          status: "CONFIRMED",
          startTime: new Date("2030-06-15T09:00:00.000Z"),
          endTime: new Date("2030-06-15T13:00:00.000Z"),
          metadata,
        }) as never
      );
      vi.mocked(prisma.resource.findUnique).mockResolvedValue({
        id: "resource-1",
        name: "Беседка №1",
        pricePerHour: 500,
      } as never);
    };

    it("завершается с суммой, которую показывает карточка, — это не переплата", async () => {
      setupLegacy(null);

      await expect(
        updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 2000, 0)
      ).resolves.toBeDefined();
    });

    it("ставка из самой брони важнее текущей ставки беседки", async () => {
      setupLegacy({ pricePerHour: "700.00" });

      await expect(
        updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 2800, 0)
      ).resolves.toBeDefined();
    });

    it("не закрывается без оплаты", async () => {
      setupLegacy({});

      await expect(
        updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 0, 0)
      ).rejects.toMatchObject({ code: "PAYMENT_REQUIRED", metadata: { shortfall: 2000 } });
    });

    it("цена 0 в снимке — это бесплатная бронь, а не отсутствие цены", async () => {
      setupLegacy({ totalPrice: "0.00" });

      await expect(
        updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 0, 0)
      ).resolves.toBeDefined();
    });
  });

  it("полный счёт поверх предоплаты не проходит, остаток — проходит", async () => {
    setupPayableBooking();
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({
        status: "CONFIRMED",
        metadata: { totalPrice: "1500.00", onlinePaidAmount: "1000", prepaidCashAmount: "200" },
      }) as never
    );

    await expect(
      updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 1500, 0)
    ).rejects.toMatchObject({ code: "PAYMENT_EXCEEDS_BILL", metadata: { due: 300 } });

    await updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 300, 0);
    expect(prisma.financialTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ totalAmount: 300 }) })
    );
  });

  it.each([
    ["ровно по счёту", "1500"],
    ["больше счёта после переноса на дешёвое время", "2000"],
  ])("полная предоплата %s: 0/0 завершает бронь без кассовой строки", async (_name, onlinePaidAmount) => {
    setupPayableBooking();
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "CONFIRMED", metadata: { totalPrice: "1500.00", onlinePaidAmount } }) as never
    );

    await updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 0, 0);

    expect(prisma.booking.updateMany).toHaveBeenCalled();
    expect(prisma.financialTransaction.create).not.toHaveBeenCalled();
  });

  it("сверяет оплату в копейках: 100.1 + 200.2 закрывают счёт 300.3", async () => {
    setupPayableBooking({ totalPrice: "300.30" });

    await expect(
      updateBookingStatus("booking-1", "COMPLETED", "manager-1", undefined, 100.1, 200.2)
    ).resolves.toBeDefined();
  });

  // T9 (CRON regression): not used today in gazebos but guarded for future
  it("CRON auto-complete bypasses PAYMENT_REQUIRED gate even when totalBill > 0", async () => {
    setupPayableBooking({ totalPrice: "1500.00" });

    await updateBookingStatus(
      "booking-1",
      "COMPLETED",
      "manager-1",
      undefined,
      undefined,
      undefined,
      undefined,
      "CRON"
    );

    expect(prisma.financialTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          totalAmount: 1500,
          cashAmount: 1500,
        }),
      })
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "booking.auto_complete",
          metadata: expect.objectContaining({ actor: "CRON" }),
        }),
      })
    );
  });
});

// ===== cancelBooking =====

describe("cancelBooking", () => {
  it("cancels a PENDING booking by its owner", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ userId: "user-1", status: "PENDING" }) as never
    );
    vi.mocked(prisma.booking.update).mockResolvedValue(
      mockBooking({ status: "CANCELLED" }) as never
    );

    await cancelBooking("booking-1", "user-1");

    expect(prisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "CANCELLED" }) })
    );
  });

  it("отмена неоплаченной брони с сайта персоналу не сообщается (он её не видел)", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ userId: "user-1", status: "PENDING", metadata: { paymentFlow: "online" } }) as never
    );
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking({ status: "CANCELLED" }) as never);

    await cancelBooking("booking-1", "user-1");

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "booking.cancelled", staffAudience: "none" })
    );
  });

  it("отмена обычной брони идёт персоналу как раньше", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ userId: "user-1", status: "PENDING" }) as never
    );
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking({ status: "CANCELLED" }) as never);

    await cancelBooking("booking-1", "user-1");

    const event = vi.mocked(enqueueNotification).mock.calls.at(-1)?.[0];
    expect(event?.type).toBe("booking.cancelled");
    expect(event).not.toHaveProperty("staffAudience");
  });

  it("throws FORBIDDEN when user is not the booking owner", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ userId: "user-1", status: "PENDING" }) as never
    );

    await expect(cancelBooking("booking-1", "other-user")).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("throws INVALID_STATUS_TRANSITION when booking is already CANCELLED", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ userId: "user-1", status: "CANCELLED" }) as never
    );

    await expect(cancelBooking("booking-1", "user-1")).rejects.toMatchObject({
      code: "INVALID_STATUS_TRANSITION",
    });
  });

  it("throws INVALID_STATUS_TRANSITION when booking is COMPLETED", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ userId: "user-1", status: "COMPLETED" }) as never
    );

    await expect(cancelBooking("booking-1", "user-1")).rejects.toMatchObject({
      code: "INVALID_STATUS_TRANSITION",
    });
  });

  it("throws BOOKING_NOT_FOUND when booking does not exist", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);

    await expect(cancelBooking("nonexistent", "user-1")).rejects.toMatchObject({
      code: "BOOKING_NOT_FOUND",
    });
  });
});

// ===== getAvailability =====

describe("getAvailability", () => {
  it("returns 11 slots per resource (11:00–22:00)", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([]); // no bookings

    const result = await getAvailability(FUTURE_DATE);

    expect(result.resources).toHaveLength(1);
    // Режим работы Барбекю Парка по п. 3.4 оферты: часы 11,12,…,21 = 11 слотов.
    expect(result.resources[0].slots).toHaveLength(11);
  });

  it("includes minBookingHours in response", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([]);

    const result = await getAvailability(FUTURE_DATE);

    expect(result.minBookingHours).toBe(4);
  });

  it("marks all slots as available when no bookings exist", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([]);

    const result = await getAvailability(FUTURE_DATE);

    expect(result.resources[0].slots.every((s) => s.isAvailable)).toBe(true);
  });

  it("marks slot as unavailable when a booking overlaps", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([
      mockBooking({
        // 12:00–13:00 Moscow = 09:00Z–10:00Z (stored in UTC).
        startTime: new Date(`${FUTURE_DATE}T09:00:00.000Z`),
        endTime: new Date(`${FUTURE_DATE}T10:00:00.000Z`),
        status: "CONFIRMED",
      }),
    ] as never);

    const result = await getAvailability(FUTURE_DATE);
    const slot12 = result.resources[0].slots.find((s) => s.startTime === "12:00");

    expect(slot12?.isAvailable).toBe(false);
  });

  it("returns correct slot time labels (first: 11:00, last: 21:00)", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([]);

    const result = await getAvailability(FUTURE_DATE);
    const slots = result.resources[0].slots;

    expect(slots[0].startTime).toBe("11:00");
    expect(slots[0].endTime).toBe("12:00");
    expect(slots[slots.length - 1].startTime).toBe("21:00");
    expect(slots[slots.length - 1].endTime).toBe("22:00");
  });

  it("filters by resourceId when provided", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([]);

    await getAvailability(FUTURE_DATE, "resource-1");

    expect(prisma.resource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "resource-1" }),
      })
    );
  });
});

// ===== #434: настройки модуля читаются сервисом =====
//
// До фикса openHour/closeHour были захардкожены — форма
// настроек их валидировала и сохраняла, но ни один сервис не читал.
describe("getAvailability уважает openHour/closeHour из настроек (#434)", () => {
  it("генерирует слоты по openHour/closeHour из Module.config, а не по хардкоду 8–23", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([]);
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { openHour: 10, closeHour: 18 },
    } as never);

    const result = await getAvailability(FUTURE_DATE);
    const slots = result.resources[0].slots;

    expect(slots).toHaveLength(8); // 10,11,...,17
    expect(slots[0].startTime).toBe("10:00");
    expect(slots[slots.length - 1].endTime).toBe("18:00");
  });

  it("отдаёт openHour/closeHour в ответе и не отдаёт снятый максимум", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([]);
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { openHour: 9, closeHour: 21 },
    } as never);

    const result = await getAvailability(FUTURE_DATE);

    expect(result.openHour).toBe(9);
    expect(result.closeHour).toBe(21);
    // Максимум длительности снят: верхняя граница брони — часы работы.
    expect(result).not.toHaveProperty("maxBookingHours");
  });

  it("падает обратно на 11–22 (режим работы из оферты), если openHour/closeHour не настроены", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([]);
    vi.mocked(prisma.module.findUnique).mockResolvedValue({ config: {} } as never);

    const result = await getAvailability(FUTURE_DATE);

    expect(result.openHour).toBe(11);
    expect(result.closeHour).toBe(22);
  });
});

// === ADMIN BOOKING ===

const validAdminInput = {
  resourceId: "resource-1",
  date: FUTURE_DATE,
  // Внутри часов работы — см. комментарий у validBookingInput.
  startTime: "12:00",
  endTime: "16:00", // 4 hours — meets minimum
  clientName: "Иванов Иван",
  clientPhone: "+7 999 123-45-67",
};

describe("createAdminBooking", () => {
  it("should create a confirmed booking with client info as top-level fields", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.booking.create).mockResolvedValue(
      mockBooking({ status: "CONFIRMED", clientName: "Иванов Иван", clientPhone: "+7 999 123-45-67" }) as never
    );

    const result = await createAdminBooking("admin-1", validAdminInput);

    expect(result.status).toBe("CONFIRMED");
    expect(prisma.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "CONFIRMED",
          userId: "client-1",
          managerId: "admin-1",
          clientName: "Иванов Иван",
          clientPhone: "+7 999 123-45-67",
          metadata: expect.objectContaining({ bookedByAdmin: true }),
        }),
      })
    );
  });

  it("сохраняет email в metadata, когда указан (issue #665)", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking({ status: "CONFIRMED" }) as never);

    await createAdminBooking("admin-1", { ...validAdminInput, email: "guest@example.com" });

    expect(prisma.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.objectContaining({ email: "guest@example.com" }),
        }),
      })
    );
  });

  it("не пишет email в metadata, когда не указан (issue #665)", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking({ status: "CONFIRMED" }) as never);

    await createAdminBooking("admin-1", validAdminInput);

    const call = vi.mocked(prisma.booking.create).mock.calls[0][0];
    expect((call.data as { metadata: Record<string, unknown> }).metadata).not.toHaveProperty("email");
  });

  // #430: телефонные брони беседок не создавали карточку гостя в CRM — бронь
  // писалась на userId=adminId без upsertClientByPhone. Эталон — ps-park.
  it("дедуплицирует гостя по телефону через upsertClientByPhone", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking({ status: "CONFIRMED" }) as never);

    await createAdminBooking("admin-1", validAdminInput);

    expect(upsertClientByPhone).toHaveBeenCalledWith("+7 999 123-45-67", {
      name: "Иванов Иван",
      source: "gazebos_booking",
    });
  });

  it("throws DURATION_BELOW_MIN when admin booking is shorter than minBookingHours", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);

    await expect(
      createAdminBooking("admin-1", { ...validAdminInput, startTime: "12:00", endTime: "14:00" }) // 2h < 4h
    ).rejects.toMatchObject({ code: "DURATION_BELOW_MIN" });
  });

  it("should enqueue notification on admin booking creation", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking({ status: "CONFIRMED", id: "new-booking" }) as never);

    await createAdminBooking("admin-1", validAdminInput);

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "booking.confirmed",
        moduleSlug: "gazebos",
        entityId: "new-booking",
        userId: "client-1",
      })
    );
  });

  // #437: booking.confirmed не постится в канал смены (шаблон убран для
  // публичных PENDING→CONFIRMED), поэтому брони по телефону нужен отдельный
  // канал-only тип события с данными клиента для шаблона.
  it("should enqueue a separate booking.admin_created event for the shift channel", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking({ status: "CONFIRMED", id: "new-booking" }) as never);

    await createAdminBooking("admin-1", validAdminInput);

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "booking.admin_created",
        moduleSlug: "gazebos",
        entityId: "new-booking",
        userId: "client-1",
        data: expect.objectContaining({
          clientName: "Иванов Иван",
          clientPhone: "+7 999 123-45-67",
          bookingId: "new-booking",
        }),
      })
    );
  });

  it("should reject if resource not found", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(null as never);

    await expect(createAdminBooking("admin-1", validAdminInput))
      .rejects.toThrow("Беседка не найдена или неактивна");
  });

  it("should reject if time slot is conflicting", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(mockBooking() as never);

    await expect(createAdminBooking("admin-1", validAdminInput))
      .rejects.toThrow("Это время уже занято");
  });

  // Этот тест ловит конфликт на внешнем pre-check, поэтому до транзакции дело не
  // доходит и авторитетная проверка под блокировкой не исполняется. Ниже —
  // сценарий именно для неё: снаружи свободно, под локом занято (#429).
  it("отказывает, если конфликт нашёлся только под блокировкой слота", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(null) // внешний pre-check: свободно
      .mockResolvedValueOnce(mockBooking() as never); // под локом: занято

    await expect(createAdminBooking("admin-1", validAdminInput))
      .rejects.toThrow("Это время уже занято");

    expect(txExecuteRaw).toHaveBeenCalled();
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it("should reject past dates", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);

    await expect(createAdminBooking("admin-1", { ...validAdminInput, date: PAST_DATE }))
      .rejects.toThrow("Нельзя бронировать на прошедшую дату");
  });

  it("should store guest count and comment in metadata", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking({ status: "CONFIRMED" }) as never);

    await createAdminBooking("admin-1", {
      ...validAdminInput,
      guestCount: 5,
      comment: "VIP клиент",
    });

    expect(prisma.booking.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: expect.objectContaining({
            guestCount: 5,
            comment: "VIP клиент",
          }),
        }),
      })
    );
  });
});

// === Timeline Tests ===

describe("getTimeline", () => {
  it("should return resources and bookings for given date", async () => {
    const resources = [
      mockResource({ id: "r1", name: "Беседка #1" }),
      mockResource({ id: "r2", name: "Беседка #2" }),
    ];
    const bookings = [
      mockBooking({
        id: "b1",
        resourceId: "r1",
        startTime: new Date(`${FUTURE_DATE}T10:00:00`),
        endTime: new Date(`${FUTURE_DATE}T12:00:00`),
        status: "CONFIRMED",
        clientName: "Иван",
        clientPhone: "+79001234567",
      }),
    ];

    vi.mocked(prisma.resource.findMany).mockResolvedValue(resources as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue(bookings as never);

    const result = await getTimeline(FUTURE_DATE);

    expect(result.date).toBe(FUTURE_DATE);
    expect(result.resources).toHaveLength(2);
    expect(result.bookings).toHaveLength(1);
    expect(result.hours).toHaveLength(11); // 11:00 … 21:00
    expect(result.hours[0]).toBe("11:00");
    expect(result.hours[10]).toBe("21:00");
    expect(result.bookings[0]).toMatchObject({
      id: "b1",
      resourceId: "r1",
      status: "CONFIRMED",
      clientName: "Иван",
    });
  });

  it("should return empty bookings for a day with no bookings", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);

    const result = await getTimeline(FUTURE_DATE);

    expect(result.bookings).toHaveLength(0);
    expect(result.resources).toHaveLength(1);
  });

  it("should only include active resources", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);

    await getTimeline(FUTURE_DATE);

    expect(prisma.resource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { moduleSlug: "gazebos", isActive: true },
      })
    );
  });

  // Тест раньше закреплял сам баг: требовал ровно ["PENDING","CONFIRMED"] и тем
  // самым фиксировал отсутствие CHECKED_IN как ожидаемое поведение. Заехавший
  // гость выпадал из сетки, слот выглядел свободным, менеджер бронировал поверх (#424).
  it("включает занимающие слот статусы, в том числе CHECKED_IN", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);

    await getTimeline(FUTURE_DATE);

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: { in: ACTIVE_BOOKING_STATUSES },
        }),
      })
    );
    expect(ACTIVE_BOOKING_STATUSES).toContain("CHECKED_IN");
  });

  it("не держит освободившиеся слоты: COMPLETED, CANCELLED и NO_SHOW вне выборки", () => {
    expect(ACTIVE_BOOKING_STATUSES).not.toContain("COMPLETED");
    expect(ACTIVE_BOOKING_STATUSES).not.toContain("CANCELLED");
    expect(ACTIVE_BOOKING_STATUSES).not.toContain("NO_SHOW");
  });
});

describe("getTimeline — имя и телефон гостя с учётной записью", () => {
  it("берёт их из профиля, когда в самой брони их нет", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([
      mockBooking({ clientName: null, clientPhone: null, user: { name: "Анна", phone: "+79001112233" } }),
      mockBooking({ id: "b2", clientName: "Пётр", clientPhone: null, user: null }),
    ] as never);

    const { bookings } = await getTimeline(FUTURE_DATE);

    expect(bookings.map((b) => [b.clientName, b.clientPhone])).toEqual([["Анна", "+79001112233"], ["Пётр", null]]);
  });
});

describe("getTimeline уважает openHour/closeHour из настроек (#434)", () => {
  it("столбцы hours строятся по Module.config, а не по хардкоду 8–23", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { openHour: 9, closeHour: 20 },
    } as never);

    const result = await getTimeline(FUTURE_DATE);

    expect(result.hours).toHaveLength(11); // 9,10,...,19
    expect(result.hours[0]).toBe("09:00");
    expect(result.hours[result.hours.length - 1]).toBe("19:00");
  });
});

// #523: quick-booking-popover.tsx hardcoded MIN_BOOKING_HOURS=4 instead of
// reading it from Module.config — getTimeline() now carries the real value.
describe("getTimeline carries minBookingHours from settings (#523)", () => {
  it("returns minBookingHours from Module.config", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { minBookingHours: 2 },
    } as never);

    const result = await getTimeline(FUTURE_DATE);

    expect(result.minBookingHours).toBe(2);
  });

  it("falls back to the default when Module.config has no minBookingHours", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.module.findUnique).mockResolvedValue({ config: {} } as never);

    const result = await getTimeline(FUTURE_DATE);

    expect(result.minBookingHours).toBe(4);
  });
});

// === Analytics Tests ===

describe("getAnalytics", () => {
  beforeEach(() => {
    // Default: no money received. Individual tests override as needed.
    vi.mocked(prisma.financialTransaction.aggregate).mockResolvedValue({
      _sum: { totalAmount: null },
    } as never);
  });

  it("should return analytics for a period with no bookings", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);

    const result = await getAnalytics("month");

    expect(result.totalBookings).toBe(0);
    expect(result.totalReceived).toBe(0);
    expect(result.completedBookings).toBe(0);
    expect(result.cancelledBookings).toBe(0);
    expect(result.totalRevenue).toBe(0);
    expect(result.averageCheck).toBe(0);
    expect(result.byDay).toHaveLength(0);
    expect(result.byResource).toHaveLength(0);
    expect(result.topHours).toHaveLength(0);
  });

  it("should calculate revenue from completed bookings", async () => {
    const bookings = [
      mockBooking({
        id: "b1",
        status: "COMPLETED",
        metadata: { totalPrice: 2000 },
        resource: mockResource(),
      }),
      mockBooking({
        id: "b2",
        status: "COMPLETED",
        metadata: { totalPrice: 3000 },
        resource: mockResource(),
      }),
      mockBooking({
        id: "b3",
        status: "CANCELLED",
        resource: mockResource(),
      }),
    ];

    vi.mocked(prisma.booking.findMany).mockResolvedValue(bookings as never);
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);

    const result = await getAnalytics("month");

    expect(result.totalBookings).toBe(3);
    expect(result.completedBookings).toBe(2);
    expect(result.cancelledBookings).toBe(1);
    expect(result.totalRevenue).toBe(5000);
    expect(result.averageCheck).toBe(2500);
  });

  it("adds stored decimal strings, numeric snapshots and zero to the same day and resource totals", async () => {
    const resource = mockResource();
    const prices = ["1100.10", 900.25, 0, "0.00"];
    vi.mocked(prisma.booking.findMany).mockResolvedValue(prices.map((totalPrice, i) => mockBooking({
      id: String(i), resourceId: resource.id, status: "COMPLETED", metadata: { totalPrice },
    })) as never);
    vi.mocked(prisma.resource.findMany).mockResolvedValue([resource] as never);
    const result = await getAnalytics("month");
    expect(result.totalRevenue).toBe(2000.35);
    expect(result.byDay).toEqual([expect.objectContaining({ revenue: 2000.35 })]);
    expect(result.byResource).toEqual([expect.objectContaining({ revenue: 2000.35 })]);
  });

  it("reports totalReceived from financial transactions independent of booking status", async () => {
    // Money can arrive (e.g. YooKassa) while the booking is still CONFIRMED,
    // not COMPLETED — so received revenue must not depend on totalRevenue.
    vi.mocked(prisma.booking.findMany).mockResolvedValue([
      mockBooking({ id: "b1", status: "CONFIRMED", resource: mockResource() }),
    ] as never);
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.financialTransaction.aggregate).mockResolvedValue({
      _sum: { totalAmount: 4000 },
    } as never);

    const result = await getAnalytics("month");

    expect(result.totalReceived).toBe(4000); // касса
    expect(result.totalRevenue).toBe(0); // нет завершённых броней
  });

  it("загрузка — доля занятых часов, а не число броней", async () => {
    vi.mocked(prisma.module.findUnique).mockResolvedValue({ config: { openHour: 10, closeHour: 20 } } as never);
    const hours = (id: string, status: string, resourceId = "resource-1") => mockBooking({
      id, status, resourceId,
      startTime: new Date(`${FUTURE_DATE}T10:00:00+03:00`), endTime: new Date(`${FUTURE_DATE}T18:00:00+03:00`),
    });
    vi.mocked(prisma.booking.findMany).mockResolvedValue([
      hours("b1", "COMPLETED"), hours("b2", "CONFIRMED"), hours("b3", "CANCELLED"),
      hours("b4", "COMPLETED", "closed-resource"),
    ] as never);
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);

    // 2 брони × 8 ч из 8 дней × 10 ч.
    expect((await getAnalytics("week")).occupancyRate).toBe(0.2);
  });

  it("не считает будущие брони прошедшей неделей", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.resource.findMany).mockResolvedValue([] as never);

    await getAnalytics("week");

    const { date } = vi.mocked(prisma.booking.findMany).mock.calls[0][0]!.where as { date: { gte: Date; lte: Date } };
    expect(date.lte.getTime()).toBeLessThanOrEqual(Date.now() + 3 * 3_600_000);
    expect(date.lte.getTime() - date.gte.getTime()).toBe(7 * 24 * 3_600_000);
  });
});

// === Paginated Bookings Tests ===

describe("listBookingsPaginated", () => {
  it("should return paginated bookings with total count", async () => {
    const bookings = [
      mockBooking({ id: "b1", resource: mockResource(), user: { name: "User1", phone: null, email: null } }),
    ];

    vi.mocked(prisma.booking.findMany).mockResolvedValue(bookings as never);
    vi.mocked(prisma.booking.count).mockResolvedValue(25 as never);

    const result = await listBookingsPaginated({ page: 1, perPage: 20 });

    expect(result.bookings).toHaveLength(1);
    expect(result.total).toBe(25);
    expect(result.page).toBe(1);
    expect(result.perPage).toBe(20);
  });

  it("should apply status filter", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.count).mockResolvedValue(0 as never);

    await listBookingsPaginated({ status: "COMPLETED" });

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "COMPLETED" }),
      })
    );
  });

  it("should apply date range filter", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.count).mockResolvedValue(0 as never);

    await listBookingsPaginated({ dateFrom: "2026-04-01", dateTo: "2026-04-14" });

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          date: { gte: new Date("2026-04-01"), lte: new Date("2026-04-14") },
        }),
      })
    );
  });

  // #438: «гость звонит: я бронировал» — найти бронь по имени/телефону.
  it("should apply search filter across clientName and clientPhone (case-insensitive)", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.count).mockResolvedValue(0 as never);

    await listBookingsPaginated({ search: "Иванов" });

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { clientName: { contains: "Иванов", mode: "insensitive" } },
            { clientPhone: { contains: "Иванов", mode: "insensitive" } },
            { user: { name: { contains: "Иванов", mode: "insensitive" } } },
            { user: { phone: { contains: "Иванов", mode: "insensitive" } } },
          ],
        }),
      })
    );
  });

  it("should not add OR clause when search is empty", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.count).mockResolvedValue(0 as never);

    await listBookingsPaginated({ status: "COMPLETED" });

    const call = vi.mocked(prisma.booking.findMany).mock.calls[0][0];
    expect(call?.where).not.toHaveProperty("OR");
  });

  // #509: bookingFilterSchema validates userId, but listBookingsPaginated
  // silently dropped it instead of filtering — this pins the fix.
  it("should apply userId filter", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.count).mockResolvedValue(0 as never);

    await listBookingsPaginated({ userId: "user-42" });

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ userId: "user-42" }),
      })
    );
  });

  it("should not add userId to where when not provided", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.count).mockResolvedValue(0 as never);

    await listBookingsPaginated({ status: "COMPLETED" });

    const call = vi.mocked(prisma.booking.findMany).mock.calls[0][0];
    expect(call?.where).not.toHaveProperty("userId");
  });
});

// ===== rescheduleBooking =====
// 2030-06-15 = суббота (выходной), 2030-06-17 = понедельник (будни).
const WEEKEND_DATE = "2030-06-15";

const priceListResource = () =>
  mockResource({
    pricePerHour: 1000,
    metadata: {
      priceList: {
        weekdayHour: 1000,
        weekdayDay: 10000,
        weekendHour: 1500,
        weekendDay: 15000,
      },
    },
  });

describe("rescheduleBooking", () => {
  // Часы работы эти тесты не проверяют — фиксируем широкое окно, чтобы
  // фикстуры на 09:00–16:00 не упирались в дефолт 11–22 из оферты.
  // Сам дефолт покрыт отдельным тестом в describe("getAvailability…").
  beforeEach(() => {
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { openHour: 8, closeHour: 23, maxDiscountPercent: 30, minBookingHours: 4 },
    } as never);
  });

  it("recomputes weekend price on a time change and writes an audit record", async () => {
    const booking = mockBooking({
      status: "CONFIRMED",
      date: new Date(WEEKEND_DATE),
      startTime: new Date(`${WEEKEND_DATE}T10:00:00+03:00`),
      endTime: new Date(`${WEEKEND_DATE}T14:00:00+03:00`),
      metadata: { totalPrice: "6000.00", basePrice: "6000.00", pricePerHour: "1500.00" },
    });
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(booking as never) // load
      .mockResolvedValueOnce(null as never); // no conflict
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(priceListResource() as never);
    vi.mocked(prisma.booking.update).mockResolvedValue({ ...booking } as never);

    await rescheduleBooking("booking-1", { endTime: "16:00" }, "manager-1");

    // 6 ч × 1500 (выходной) = 9000, дневной тариф 15000 не применяется.
    expect(prisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: "booking-1" }),
        data: expect.objectContaining({
          metadata: expect.objectContaining({
            totalPrice: "9000.00",
            pricePerHour: "1500.00",
          }),
        }),
      })
    );
    expect(prisma.auditLog.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          action: "booking.reschedule",
          entity: "Booking",
          entityId: "booking-1",
        }),
      })
    );
  });

  it("rejects a reschedule that conflicts with another booking", async () => {
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(
        mockBooking({ status: "CONFIRMED", metadata: {} }) as never
      )
      .mockResolvedValueOnce(mockBooking({ id: "other" }) as never);
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);

    await expect(
      rescheduleBooking("booking-1", { startTime: "10:00", endTime: "15:00" }, "m1")
    ).rejects.toThrow("Это время уже занято");
  });

  it("refuses to edit a completed booking", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValueOnce(
      mockBooking({ status: "COMPLETED" }) as never
    );

    await expect(
      rescheduleBooking("booking-1", { endTime: "16:00" }, "m1")
    ).rejects.toThrow("активные брони");
  });

  // #434: часы работы и максимальная длительность были захардкожены.
  it("OUTSIDE_WORKING_HOURS уважает настроенные openHour/closeHour, а не хардкод 8–23", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValueOnce(
      mockBooking({ status: "CONFIRMED" }) as never
    );
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { openHour: 10, closeHour: 20, minBookingHours: 4 },
    } as never);

    // 09:00 — до настроенного openHour=10, хотя это внутри старого хардкода 8–23.
    await expect(
      rescheduleBooking("booking-1", { startTime: "09:00", endTime: "13:00" }, "m1")
    ).rejects.toMatchObject({ code: "OUTSIDE_WORKING_HOURS" });
  });
});

describe("уведомления при переносе брони (#433)", () => {
  // Часы работы эти тесты не проверяют — фиксируем широкое окно, чтобы
  // фикстуры на 09:00–16:00 не упирались в дефолт 11–22 из оферты.
  // Сам дефолт покрыт отдельным тестом в describe("getAvailability…").
  beforeEach(() => {
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { openHour: 8, closeHour: 23, maxDiscountPercent: 30, minBookingHours: 4 },
    } as never);
  });

  it("при конфликте слота отклоняет перенос до отправки уведомления", async () => {
    const booking = mockBooking({
      status: "CONFIRMED",
      startTime: new Date(`${FUTURE_DATE}T10:00:00+03:00`),
      endTime: new Date(`${FUTURE_DATE}T11:00:00+03:00`),
    });
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(booking as never) // load
      .mockResolvedValueOnce(mockBooking({ id: "other" }) as never); // conflict under lock
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(
      mockResource() as never
    );

    await expect(
      rescheduleBooking("booking-1", { endTime: "15:00" }, "manager-1")
    ).rejects.toThrow("Это время уже занято");

    expect(enqueueNotification).not.toHaveBeenCalled();
  });

  it("шлёт booking.rescheduled клиенту при переносе времени/ресурса", async () => {
    // Явный +03:00: mockBooking() без офсета хранит "10:00" как UTC (13:00 Moscow),
    // а formatTime() всегда показывает Moscow — нужен настоящий Moscow-инстант,
    // чтобы oldStartTime/oldEndTime совпали с ожидаемой строкой.
    const booking = mockBooking({
      status: "CONFIRMED",
      userId: "user-1",
      startTime: new Date(`${FUTURE_DATE}T10:00:00+03:00`),
      endTime: new Date(`${FUTURE_DATE}T11:00:00+03:00`),
    });
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(booking as never)
      .mockResolvedValueOnce(null as never);
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.update).mockResolvedValue(booking as never);

    await rescheduleBooking("booking-1", { endTime: "15:00" }, "manager-1");

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "booking.rescheduled",
        moduleSlug: "gazebos",
        entityId: "booking-1",
        userId: "user-1",
        data: expect.objectContaining({
          oldStartTime: "10:00",
          oldEndTime: "11:00",
          startTime: "10:00",
          endTime: "15:00",
        }),
      })
    );
  });

  it("не шлёт booking.rescheduled, если время и ресурс не менялись", async () => {
    const booking = mockBooking({
      status: "CONFIRMED",
      userId: "user-1",
      startTime: new Date(`${FUTURE_DATE}T10:00:00`),
      endTime: new Date(`${FUTURE_DATE}T15:00:00`), // 5ч — проходит DURATION_BELOW_MIN
    });
    vi.mocked(prisma.booking.findFirst).mockResolvedValueOnce(booking as never);
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.update).mockResolvedValue(booking as never);

    await rescheduleBooking("booking-1", { clientName: "Новое имя" }, "manager-1");

    expect(enqueueNotification).not.toHaveBeenCalled();
  });
});

// ===== createBooking public-booking gate =====

describe("createBooking public gate", () => {
  it("blocks public booking when disabled in module config", async () => {
    // Действует только на этот вызов (createBooking падает до getMinBookingHours).
    vi.mocked(prisma.module.findUnique).mockResolvedValueOnce({
      config: { publicBookingEnabled: false },
    } as never);

    await expect(createBooking("user-1", validBookingInput)).rejects.toThrow(
      "временно недоступно"
    );
  });
});

// ===== #429: конфликт-чек и запись под блокировкой слота =====
//
// Эти тесты падали бы до фикса: чек делался через prisma вне транзакции, поэтому
// ни $transaction, ни advisory-блокировки в createBooking не было вовсе.
describe("сериализация слота (#429)", () => {
  it("createBooking делает чек и запись в одной транзакции под блокировкой", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    await createBooking("user-1", validBookingInput);

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(txExecuteRaw).toHaveBeenCalled();
  });

  it("createBooking не пишет бронь, если конфликт нашёлся уже под блокировкой", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    // Гонка: снаружи было свободно, но к моменту блокировки слот занят.
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(mockBooking() as never);

    await expect(createBooking("user-1", validBookingInput)).rejects.toThrow("уже занято");
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it("rescheduleBooking блокирует целевой слот при смене времени", async () => {
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(mockBooking() as never) // саму бронь нашли
      .mockResolvedValueOnce(null); // конфликтов на новом слоте нет
    // Именно findFirst: rescheduleBooking ищет ресурс через него, а findUnique в
    // gazebos/service.ts не используется вообще. С findUnique тест проходил только
    // за счёт утечки мока из соседнего теста — clearAllMocks() чистит историю
    // вызовов, но не реализацию, — и в одиночном прогоне падал.
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking() as never);

    await rescheduleBooking(
      "booking-1",
      { date: FUTURE_DATE, startTime: "16:00", endTime: "20:00" },
      "manager-1"
    );

    expect(txExecuteRaw).toHaveBeenCalled();
  });
});

// ===== #424: CHECKED_IN занимает слот =====
//
// До фикса конфликт-чеки фильтровали ["PENDING","CONFIRMED"], поэтому заехавший
// гость был невидим: слот считался свободным и менеджер бронировал поверх него.
describe("CHECKED_IN занимает слот (#424)", () => {
  it("createBooking отказывает, если слот занят заехавшим гостем", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    // Мок эмулирует фильтрацию Prisma: заехавший гость «найдётся» только если
    // запрос действительно спросил CHECKED_IN. С безусловным mockResolvedValue
    // тест проходил бы и на старом коде — он проверял бы «падаем, когда БД
    // вернула конфликт», а не «спрашиваем у БД правильный список статусов».
    vi.mocked(prisma.booking.findFirst).mockImplementation((async (args: {
      where?: { status?: { in?: string[] } };
    }) => {
      const asked = args?.where?.status?.in ?? [];
      return asked.includes("CHECKED_IN") ? mockBooking({ status: "CHECKED_IN" }) : null;
    }) as never);

    await expect(createBooking("user-1", validBookingInput)).rejects.toThrow("уже занято");
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it("конфликт-чек createBooking спрашивает у БД все занимающие статусы", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    await createBooking("user-1", validBookingInput);

    expect(prisma.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ACTIVE_BOOKING_STATUSES } }),
      })
    );
  });

  it("getAvailability не отдаёт как свободный слот с заехавшим гостем", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);

    await getAvailability(FUTURE_DATE);

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: { in: ACTIVE_BOOKING_STATUSES } }),
      })
    );
  });
});

// ===== #478: NO_SHOW → CHECKED_IN не проверял занятость слота =====
//
// Слот честно освобождается, когда бронь уходит в NO_SHOW (#424, #429), и мог
// быть отдан другому гостю. До фикса реактивация неявки была голым update без
// конфликт-чека и блокировки — опоздавший гость создавал двойную бронь.
describe("NO_SHOW → CHECKED_IN конфликт-чек (#478)", () => {
  it("проходит на свободный слот (регрессия на фичу позднего заезда)", async () => {
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(
        mockBooking({ status: "NO_SHOW", startTime: new Date(`${FUTURE_DATE}T10:00:00`) }) as never
      ) // саму бронь нашли
      .mockResolvedValueOnce(null); // слот свободен под блокировкой
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking({ status: "CHECKED_IN" }) as never);

    await checkInBooking("booking-1", "manager-1");

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(txExecuteRaw).toHaveBeenCalled();
    expect(prisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "CHECKED_IN", managerId: "manager-1" }),
      })
    );
  });

  it("отдаёт BOOKING_CONFLICT и не меняет статус, если слот уже занят другой бронью", async () => {
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(
        mockBooking({ status: "NO_SHOW", startTime: new Date(`${FUTURE_DATE}T10:00:00`) }) as never
      ) // саму бронь нашли
      .mockResolvedValueOnce(mockBooking({ id: "booking-2", status: "CONFIRMED" }) as never); // конфликт под блокировкой

    await expect(checkInBooking("booking-1", "manager-1")).rejects.toMatchObject({
      code: "BOOKING_CONFLICT",
    });
    expect(prisma.booking.update).not.toHaveBeenCalled();
  });

  it("CONFIRMED → CHECKED_IN не берёт лишней блокировки слота (уже занимал его)", async () => {
    const pastStart = new Date(Date.now() - 10 * 60 * 1000); // 10 min ago — условие перехода
    vi.mocked(prisma.booking.findFirst).mockResolvedValueOnce(
      mockBooking({ status: "CONFIRMED", startTime: pastStart }) as never
    );
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking({ status: "CHECKED_IN" }) as never);

    await checkInBooking("booking-1", "manager-1");

    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

// ===== #423: soft-deleted брони исключены из чтения =====
//
// До фикса `deletedAt: null` стоял только в rescheduleBooking — удалённая через
// админку бронь навсегда блокировала слот (конфликт-чек её видел), возвращалась
// в списки после перезагрузки и попадала в аналитику.
describe("soft-delete filter (deletedAt: null) в чтениях (#423)", () => {
  it("listBookings добавляет deletedAt: null в where", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.count).mockResolvedValue(0 as never);

    await listBookings();

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null, moduleSlug: "gazebos" }),
      })
    );
    expect(prisma.booking.count).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  it("getBooking фильтрует по deletedAt: null", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);

    await getBooking("some-id");

    expect(prisma.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  it("createBooking игнорирует soft-deleted брони в конфликт-чеке", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    await createBooking("user-1", validBookingInput);

    expect(prisma.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  it("createAdminBooking игнорирует soft-deleted брони в обоих конфликт-чеках", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking({ status: "CONFIRMED" }) as never);

    await createAdminBooking("admin-1", validAdminInput);

    const calls = vi.mocked(prisma.booking.findFirst).mock.calls;
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const [args] of calls) {
      expect((args as { where: Record<string, unknown> }).where).toMatchObject({ deletedAt: null });
    }
  });

  it("updateBookingStatus ищет бронь с фильтром deletedAt: null", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);

    await expect(updateBookingStatus("booking-1", "CONFIRMED")).rejects.toMatchObject({
      code: "BOOKING_NOT_FOUND",
    });

    expect(prisma.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  it("cancelBooking ищет бронь с фильтром deletedAt: null", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);

    await expect(cancelBooking("booking-1", "user-1")).rejects.toMatchObject({
      code: "BOOKING_NOT_FOUND",
    });

    expect(prisma.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  it("checkInBooking ищет бронь с фильтром deletedAt: null", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);

    await expect(checkInBooking("booking-1", "manager-1")).rejects.toMatchObject({
      code: "BOOKING_NOT_FOUND",
    });

    expect(prisma.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  it("markNoShow ищет бронь с фильтром deletedAt: null", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);

    await expect(markNoShow("booking-1", "manager-1")).rejects.toMatchObject({
      code: "BOOKING_NOT_FOUND",
    });

    expect(prisma.booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  // #440: порог неявки был захардкожен `30` — markNoShow всегда проверял
  // ровно 30 минут после startTime, настройка Module.config.noShowThresholdMinutes
  // ни на что не влияла.
  describe("порог неявки конфигурируем (#440)", () => {
    it("уважает настроенный noShowThresholdMinutes из Module.config", async () => {
      vi.mocked(prisma.module.findUnique).mockResolvedValue({
        config: { noShowThresholdMinutes: 10 },
      } as never);
      const startedAgo = new Date(Date.now() - 15 * 60 * 1000); // 15 минут назад
      vi.mocked(prisma.booking.findFirst).mockResolvedValue(
        mockBooking({ status: "CONFIRMED", startTime: startedAgo }) as never
      );
      vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking({ status: "NO_SHOW" }) as never);

      // 15 минут прошло, порог настроен на 10 — переход должен пройти.
      await expect(markNoShow("booking-1", "manager-1")).resolves.toBeDefined();
    });

    it("без настройки использует дефолт 30 минут (DEFAULT_NO_SHOW_THRESHOLD_MINUTES)", async () => {
      vi.mocked(prisma.module.findUnique).mockResolvedValue({ config: {} } as never);
      const startedAgo = new Date(Date.now() - 15 * 60 * 1000); // 15 минут назад
      vi.mocked(prisma.booking.findFirst).mockResolvedValue(
        mockBooking({ status: "CONFIRMED", startTime: startedAgo }) as never
      );

      // 15 минут прошло, дефолтный порог — 30: переход должен отклоняться.
      await expect(markNoShow("booking-1", "manager-1")).rejects.toMatchObject({
        code: "TRANSITION_CONDITION_NOT_MET",
      });
    });
  });

  it("getAvailability не блокирует слот soft-deleted бронью", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);

    const result = await getAvailability(FUTURE_DATE);

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
    // С нулём (не считая soft-deleted) броней каждый слот свободен.
    expect(result.resources[0].slots.every((s) => s.isAvailable)).toBe(true);
  });

  it("getTimeline фильтрует soft-deleted брони", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);

    await getTimeline(FUTURE_DATE);

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  it("getAnalytics фильтрует soft-deleted брони", async () => {
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.financialTransaction.aggregate).mockResolvedValue({
      _sum: { totalAmount: null },
    } as never);

    await getAnalytics("month");

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  it("listBookingsPaginated фильтрует soft-deleted брони", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.count).mockResolvedValue(0 as never);
    vi.mocked(prisma.resource.findMany).mockResolvedValue([] as never);

    await listBookingsPaginated({});

    expect(prisma.booking.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });

  it("rescheduleBooking игнорирует soft-deleted брони в конфликт-чеке целевого слота", async () => {
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(mockBooking() as never) // саму бронь нашли
      .mockResolvedValueOnce(null as never); // конфликтов (среди живых) на новом слоте нет
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking() as never);

    await rescheduleBooking(
      "booking-1",
      { date: FUTURE_DATE, startTime: "16:00", endTime: "20:00" },
      "manager-1"
    );

    // Второй вызов findFirst — это конфликт-чек внутри транзакции переноса.
    expect(prisma.booking.findFirst).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({ deletedAt: null }),
      })
    );
  });
});

// === АКЦЕПТ ОФЕРТЫ ===

describe("createBooking — фиксация акцепта", () => {
  beforeEach(() => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);
    vi.mocked(prisma.offerVersion.findFirst).mockResolvedValue(CURRENT_OFFER as never);
  });

  it("пишет редакцию, хеш, момент, IP и user-agent", async () => {
    const before = Date.now();
    await createBooking("user-1", acceptedBookingInput, {
      ip: "203.0.113.7",
      userAgent: "Mozilla/5.0 (тест)",
    });

    const data = vi.mocked(prisma.booking.create).mock.calls[0][0].data as Record<string, unknown>;
    expect(data.offerVersionId).toBe("ov-1");
    expect(data.offerContentHash).toBe("hash-v1");
    expect(data.acceptedIp).toBe("203.0.113.7");
    expect(data.acceptedUserAgent).toBe("Mozilla/5.0 (тест)");
    expect((data.acceptedOfferAt as Date).getTime()).toBeGreaterThanOrEqual(before);
  });

  it("не выдумывает согласие на рекламу", async () => {
    await createBooking("user-1", acceptedBookingInput);
    const data = vi.mocked(prisma.booking.create).mock.calls[0][0].data as Record<string, unknown>;
    expect(data.acceptedMarketing).toBe(false);
  });

  it("пишет согласие на рекламу, когда оно пришло из тела запроса", async () => {
    await createBooking("user-1", { ...acceptedBookingInput, acceptMarketing: true });
    const data = vi.mocked(prisma.booking.create).mock.calls[0][0].data as Record<string, unknown>;
    expect(data.acceptedMarketing).toBe(true);
  });

  it("НЕ пишет акцепт, если его не было в запросе (бот, Mini App)", async () => {
    await createBooking("user-1", validBookingInput);
    const data = vi.mocked(prisma.booking.create).mock.calls[0][0].data as Record<string, unknown>;
    expect(data.acceptedOfferAt).toBeUndefined();
    expect(data.offerVersionId).toBeUndefined();
    expect(data.offerContentHash).toBeUndefined();
    expect(data.acceptedMarketing).toBeUndefined();
  });

  it("отказывает, если редакция сменилась, пока клиент читал документ", async () => {
    vi.mocked(prisma.offerVersion.findFirst).mockResolvedValue({
      ...CURRENT_OFFER,
      slug: "v2",
    } as never);

    await expect(
      createBooking("user-1", acceptedBookingInput)
    ).rejects.toMatchObject({ code: "OFFER_VERSION_STALE" });
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it("отказывает, если оферта ещё не опубликована", async () => {
    vi.mocked(prisma.offerVersion.findFirst).mockResolvedValue(null as never);

    await expect(
      createBooking("user-1", acceptedBookingInput)
    ).rejects.toMatchObject({ code: "OFFER_NOT_PUBLISHED" });
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it("кладёт в бронь хеш токена управления, а не сам токен", async () => {
    process.env.AUTH_SECRET = "test-secret";
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking() as never);

    const result = await createBooking("user-1", acceptedBookingInput);

    // Токен выводится из id брони, поэтому хеш проставляется отдельным update
    // после вставки — на create его ещё нет.
    const update = vi
      .mocked(prisma.booking.update)
      .mock.calls.find((c) => "manageTokenHash" in (c[0].data as object));
    expect(update).toBeDefined();
    const hash = (update![0].data as Record<string, unknown>).manageTokenHash;
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.manageToken).toBeTruthy();
    expect(hash).not.toBe(result.manageToken);
  });

  it("без секрета самообслуживания бронь всё равно создаётся", async () => {
    const auth = process.env.AUTH_SECRET;
    const nextAuth = process.env.NEXTAUTH_SECRET;
    const manage = process.env.BOOKING_MANAGE_SECRET;
    delete process.env.AUTH_SECRET;
    delete process.env.NEXTAUTH_SECRET;
    delete process.env.BOOKING_MANAGE_SECRET;

    const result = await createBooking("user-1", acceptedBookingInput);

    expect(result.id).toBeTruthy();
    expect(result.manageToken).toBeNull();
    expect(
      vi.mocked(prisma.booking.update).mock.calls.some(
        (c) => "manageTokenHash" in (c[0].data as object)
      )
    ).toBe(false);

    if (auth) process.env.AUTH_SECRET = auth;
    if (nextAuth) process.env.NEXTAUTH_SECRET = nextAuth;
    if (manage) process.env.BOOKING_MANAGE_SECRET = manage;
  });

  it("требует e-mail у гостя — иначе подтверждение доставить некуда", async () => {
    await expect(
      createBooking(null, {
        ...acceptedBookingInput,
        guestName: "Иван",
        guestPhone: "+79001234567",
      })
    ).rejects.toMatchObject({ code: "GUEST_EMAIL_REQUIRED" });
  });
});

// ===== Бронь на весь день: часы работы вместо максимума длительности =====
//
// Инцидент: клиент просил беседку на весь день, максимум длительности
// (`maxBookingHours` = 8 при рабочем окне 11:00–22:00) записать этого не дал,
// оформили 6 часов — и хвост дня система считала свободным, продала другому
// клиенту онлайн. Максимум снят: верхняя граница брони — часы работы, которые
// при создании не проверялись вообще (только при переносе админом).
describe("бронь на весь день и границы рабочего дня", () => {
  // Дефолт из оферты, п. 3.4: 11:00–22:00 (закрывающие полчаса — на уборку).
  const FULL_DAY = { startTime: "11:00", endTime: "22:00" };
  const WEEKDAY_DATE = "2030-06-17"; // понедельник, будний тариф

  function stubCreate() {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(priceListResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null as never);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);
  }

  function createdMetadata(): Record<string, unknown> {
    const call = vi.mocked(prisma.booking.create).mock.calls[0][0];
    return (call.data as { metadata: Record<string, unknown> }).metadata;
  }

  it("публичная бронь на весь рабочий день проходит — верхнего лимита больше нет", async () => {
    stubCreate();

    await expect(
      createBooking("user-1", { ...validBookingInput, ...FULL_DAY })
    ).resolves.toBeDefined();
  });

  it("админ-бронь на весь рабочий день проходит", async () => {
    stubCreate();

    await expect(
      createAdminBooking("admin-1", { ...validAdminInput, ...FULL_DAY })
    ).resolves.toBeDefined();
  });

  it("отклоняет публичную бронь, начинающуюся до открытия", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);

    await expect(
      createBooking("user-1", { ...validBookingInput, startTime: "10:00", endTime: "16:00" })
    ).rejects.toMatchObject({ code: "OUTSIDE_WORKING_HOURS" });
  });

  it("отклоняет публичную бронь, заканчивающуюся после закрытия", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);

    await expect(
      createBooking("user-1", { ...validBookingInput, startTime: "18:00", endTime: "23:00" })
    ).rejects.toMatchObject({ code: "OUTSIDE_WORKING_HOURS" });
  });

  it("отклоняет админ-бронь вне часов работы — послаблений менеджеру нет", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);

    await expect(
      createAdminBooking("admin-1", { ...validAdminInput, startTime: "08:00", endTime: "13:00" })
    ).rejects.toMatchObject({ code: "OUTSIDE_WORKING_HOURS" });
  });

  it("уважает настроенные openHour/closeHour, а не дефолт 11–22", async () => {
    stubCreate();
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { openHour: 9, closeHour: 20, minBookingHours: 4 },
    } as never);

    await expect(
      createBooking("user-1", { ...validBookingInput, startTime: "09:00", endTime: "13:00" })
    ).resolves.toBeDefined();
  });

  it("пишет fullDay и дневной тариф в metadata при выкупе дня (выходной)", async () => {
    stubCreate();

    // 11 ч × 1500 = 16500 по часам против дневного 15000 — применяется дневной.
    await createBooking("user-1", { ...validBookingInput, ...FULL_DAY });

    expect(createdMetadata()).toMatchObject({
      fullDay: true,
      appliedDayRate: true,
      totalPrice: "15000.00",
    });
  });

  it("пишет дневной тариф и на буднях", async () => {
    stubCreate();

    // 11 ч × 1000 = 11000 против дневного 10000.
    await createBooking("user-1", {
      ...validBookingInput,
      ...FULL_DAY,
      date: WEEKDAY_DATE,
    });

    expect(createdMetadata()).toMatchObject({
      fullDay: true,
      appliedDayRate: true,
      totalPrice: "10000.00",
    });
  });

  it("админ-бронь на весь день тоже помечается в metadata", async () => {
    stubCreate();

    await createAdminBooking("admin-1", { ...validAdminInput, ...FULL_DAY });

    expect(createdMetadata()).toMatchObject({ fullDay: true, appliedDayRate: true });
  });

  it("обычная бронь не помечается как выкуп дня", async () => {
    stubCreate();

    // 4 ч × 1500 = 6000 — дешевле дневного, дневной тариф не применяется.
    await createBooking("user-1", validBookingInput);

    expect(createdMetadata()).toMatchObject({
      fullDay: false,
      appliedDayRate: false,
      totalPrice: "6000.00",
    });
  });

  it("самоперенос клиента по токену тоже не выпускает бронь за часы работы", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "CONFIRMED", metadata: {} }) as never
    );

    await expect(
      rescheduleBookingByClient("booking-1", {
        date: FUTURE_DATE,
        startTime: "08:00",
        endTime: "13:00",
      })
    ).rejects.toMatchObject({ code: "OUTSIDE_WORKING_HOURS" });
  });
});

// ===== Брони, оформленные по старым часам работы =====
//
// На проде Module.config держал окно 08:00–23:00 при том, что оферта задаёт
// 11:00–22:30 (п. 3.4). Расхождение чинится скриптом данных, но на момент
// сужения часов в базе уже лежали брони на 22:00–23:00. Проверка часов
// существует, чтобы не дать ПОСТАВИТЬ бронь вне смены, и не должна запирать
// редактирование того, что оформлено раньше.
describe("редактирование брони, оформленной по старым часам работы", () => {
  beforeEach(() => {
    // Часы уже приведены к оферте.
    vi.mocked(prisma.module.findUnique).mockResolvedValue({
      config: { openHour: 11, closeHour: 22, maxDiscountPercent: 30, minBookingHours: 4 },
    } as never);
  });

  /** Бронь 22:00–23:00 — вне нового окна, но внутри старого. */
  function legacyLateBooking() {
    return mockBooking({
      status: "CONFIRMED",
      date: new Date(WEEKEND_DATE),
      startTime: new Date(`${WEEKEND_DATE}T18:00:00+03:00`),
      endTime: new Date(`${WEEKEND_DATE}T23:00:00+03:00`),
      metadata: { totalPrice: "7500.00", basePrice: "7500.00", pricePerHour: "1500.00" },
    });
  }

  it("правка без изменения времени проходит, хотя бронь выходит за часы работы", async () => {
    const booking = legacyLateBooking();
    vi.mocked(prisma.booking.findFirst).mockResolvedValueOnce(booking as never);
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(priceListResource() as never);
    vi.mocked(prisma.booking.update).mockResolvedValue({ ...booking } as never);

    await expect(
      rescheduleBooking("booking-1", { clientName: "Петров Пётр" }, "m1")
    ).resolves.toBeDefined();
  });

  it("перенос этой же брони на время вне часов работы по-прежнему отклоняется", async () => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValueOnce(legacyLateBooking() as never);
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(priceListResource() as never);

    await expect(
      rescheduleBooking("booking-1", { startTime: "17:00", endTime: "23:00" }, "m1")
    ).rejects.toMatchObject({ code: "OUTSIDE_WORKING_HOURS" });
  });

  it("перенос внутрь часов работы проходит и пересчитывает цену", async () => {
    const booking = legacyLateBooking();
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(booking as never)
      .mockResolvedValueOnce(null as never); // нет конфликта
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(priceListResource() as never);
    vi.mocked(prisma.booking.update).mockResolvedValue({ ...booking } as never);

    await expect(
      rescheduleBooking("booking-1", { startTime: "17:00", endTime: "22:00" }, "m1")
    ).resolves.toBeDefined();
  });
});

// === Уведомление о новой брони: сценарий подтверждения (paymentFlow) ===
//
// Раньше booking.created уходил до попытки оплаты с безусловным «Требуется
// подтверждение» в админ-чат — даже для брони, которую подтвердит сама оплата.

describe("createBooking — уведомление о новой брони", () => {
  const createdEvent = () =>
    vi.mocked(enqueueNotification).mock.calls
      .map((c) => c[0])
      .find((event) => event.type === "booking.created");

  beforeEach(() => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking() as never);
    vi.mocked(prisma.offerVersion.findFirst).mockResolvedValue(CURRENT_OFFER as never);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("без онлайн-оплаты — manual: админ-чат просят подтвердить", async () => {
    await createBooking("user-1", acceptedBookingInput);

    expect(createdEvent()?.data).toEqual(
      expect.objectContaining({ paymentFlow: "manual", resourceName: expect.any(String) })
    );
    expect(createdEvent()).not.toHaveProperty("staffAudience");
  });

  /** ЮKassa настроена, акцепт есть, бронь находится для платежа. */
  function arrangeOnlinePayment() {
    vi.stubEnv("YOOKASSA_SHOP_ID", "shop");
    vi.stubEnv("YOOKASSA_SECRET_KEY", "secret");
    // Первый findFirst — конфликт-чек (свободно), второй — бронь для платежа.
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(mockBooking({ metadata: { totalPrice: "4000.00" } }) as never);
    vi.mocked(prisma.resource.findUnique).mockResolvedValue({ name: "Беседка №1" } as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ email: "a@b.ru", phone: null } as never);
  }

  it("ЮKassa не ответила (PAYMENT_CREATE_FAILED) — manual, менеджер подтвердит", async () => {
    arrangeOnlinePayment();
    vi.mocked(createOnlinePayment).mockRejectedValue(
      new PaymentError("PAYMENT_CREATE_FAILED", "Провайдер недоступен")
    );

    const result = await createBooking("user-1", acceptedBookingInput);

    expect(result.payment).toBeNull();
    expect(createdEvent()?.data.paymentFlow).toBe("manual");
    expect(createdEvent()).not.toHaveProperty("staffAudience");
  });

  it("неожиданная ошибка при создании платежа — бронь в PENDING, о ней сообщаем (manual) и пробрасываем", async () => {
    arrangeOnlinePayment();
    vi.mocked(createOnlinePayment).mockRejectedValue(new Error("db down"));

    await expect(createBooking("user-1", acceptedBookingInput)).rejects.toThrow("db down");
    expect(createdEvent()?.data.paymentFlow).toBe("manual");
  });

  it("бронь из бота при настроенной ЮKassa — link: клиент оплатит по ссылке", async () => {
    vi.stubEnv("YOOKASSA_SHOP_ID", "shop");
    vi.stubEnv("YOOKASSA_SECRET_KEY", "secret");
    vi.stubEnv("AUTH_SECRET", "test-secret");

    await createBooking("user-1", validBookingInput);

    expect(createOnlinePayment).not.toHaveBeenCalled();
    expect(createdEvent()?.data.paymentFlow).toBe("link");
    expect(createdEvent()).not.toHaveProperty("staffAudience");
  });

  it("ссылка на оплату выдана — online: персоналу не идёт, флаг сохранён в брони", async () => {
    arrangeOnlinePayment();
    vi.mocked(createOnlinePayment).mockResolvedValue({
      id: "pay-1",
      confirmationUrl: "https://yookassa.example/pay",
    } as never);

    const result = await createBooking("user-1", acceptedBookingInput);

    expect(result.payment).toEqual({ id: "pay-1", confirmationUrl: "https://yookassa.example/pay" });
    expect(createdEvent()?.data.paymentFlow).toBe("online");
    expect(createdEvent()?.staffAudience).toBe("none");
    // Флаг нужен отмене за неоплату: чат не видел создания — не увидит и отмены.
    const flagUpdate = vi
      .mocked(prisma.booking.update)
      .mock.calls.find((c) => "metadata" in (c[0].data as object));
    expect((flagUpdate?.[0].data as { metadata: Record<string, unknown> }).metadata).toEqual(
      expect.objectContaining({ paymentFlow: "online" })
    );
  });

  it("сбой записи флага не роняет бронь с созданным платежом", async () => {
    arrangeOnlinePayment();
    vi.mocked(createOnlinePayment).mockResolvedValue({
      id: "pay-1",
      confirmationUrl: "https://yookassa.example/pay",
    } as never);
    vi.mocked(prisma.booking.update).mockImplementation(((args: { data: object }) =>
      "metadata" in args.data
        ? Promise.reject(new Error("write failed"))
        : Promise.resolve(mockBooking())) as never);

    const result = await createBooking("user-1", acceptedBookingInput);

    expect(result.payment?.id).toBe("pay-1");
    expect(createdEvent()?.data.paymentFlow).toBe("online");
  });

  it("платёж с битыми данными (бронь отменена) — о брони не сообщаем", async () => {
    arrangeOnlinePayment();
    vi.mocked(createOnlinePayment).mockRejectedValue(
      new PaymentError("PAYMENT_INVALID_AMOUNT", "Неверная сумма")
    );

    await expect(createBooking("user-1", acceptedBookingInput)).rejects.toThrow("Неверная сумма");
    expect(createdEvent()).toBeUndefined();
  });
});

// ===== Прошедшее время =====

describe("прошедшее время закрыто для клиентов", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // Чтения обычных тестов: ресурс есть, конфликтов нет.
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.resource.findMany).mockResolvedValue([mockResource()] as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);
  });
  afterEach(() => vi.useRealTimers());

  const today = { ...validBookingInput, date: "2030-06-17" };

  it("бронь на прошедший час сегодня — DATE_IN_PAST", async () => {
    vi.setSystemTime(new Date("2030-06-17T13:30:00+03:00"));

    await expect(createBooking("user-1", today)).rejects.toMatchObject({ code: "DATE_IN_PAST" });
    expect(prisma.booking.create).not.toHaveBeenCalled();
  });

  it("слот, начинающийся ровно сейчас, уже закрыт, следующий — открыт", async () => {
    vi.setSystemTime(new Date("2030-06-17T12:00:00+03:00"));

    await expect(createBooking("user-1", today)).rejects.toMatchObject({ code: "DATE_IN_PAST" });
    await expect(
      createBooking("user-1", { ...today, startTime: "13:00", endTime: "17:00" })
    ).resolves.toBeDefined();
  });

  it("«сегодня» считается по Москве: в 01:30 МСК вчерашний день закрыт", async () => {
    // В UTC ещё 16 июня — старая проверка по дате такую бронь пропускала.
    vi.setSystemTime(new Date("2030-06-17T01:30:00+03:00"));

    await expect(
      createBooking("user-1", { ...today, date: "2030-06-16" })
    ).rejects.toMatchObject({ code: "DATE_IN_PAST" });
    await expect(createBooking("user-1", today)).resolves.toBeDefined();
  });

  it("клиент не переносит бронь на прошедший час", async () => {
    vi.setSystemTime(new Date("2030-06-17T13:30:00+03:00"));
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "CONFIRMED", date: new Date("2030-06-20"),
        startTime: new Date("2030-06-20T12:00:00+03:00"), endTime: new Date("2030-06-20T16:00:00+03:00") }) as never
    );

    await expect(
      rescheduleBookingByClient("booking-1", { date: "2030-06-17", startTime: "12:00", endTime: "16:00" })
    ).rejects.toMatchObject({ code: "DATE_IN_PAST" });
  });

  it("getAvailability закрывает начавшиеся слоты сегодняшнего дня и не трогает завтрашние", async () => {
    vi.setSystemTime(new Date("2030-06-17T13:30:00+03:00"));

    const [day] = (await getAvailability("2030-06-17")).resources;
    expect(day.slots.filter((s) => !s.isAvailable).map((s) => s.startTime)).toEqual(["11:00", "12:00", "13:00"]);

    const [next] = (await getAvailability("2030-06-18")).resources;
    expect(next.slots.every((s) => s.isAvailable)).toBe(true);
  });
});

// ===== E-mail гостя, перенос клиентом, отмена =====

describe("гостевая бронь: e-mail не теряется", () => {
  const guestInput = {
    ...validBookingInput, guestName: "Гость", guestPhone: "+79001234567", email: "guest@example.com",
    acceptOffer: true as const, offerVersionSlug: "v1", acceptMarketing: false,
  };

  beforeEach(() => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.offerVersion.findFirst).mockResolvedValue(CURRENT_OFFER as never);
    vi.mocked(prisma.booking.create).mockImplementation(((args: { data: object }) => {
      const created = { ...mockBooking({ userId: null }), ...args.data };
      vi.mocked(prisma.booking.findFirst).mockResolvedValue(created as never);
      return Promise.resolve(created);
    }) as never);
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking() as never);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("сохраняется в metadata и уходит в платёж (чек 54-ФЗ)", async () => {
    vi.stubEnv("YOOKASSA_SHOP_ID", "shop");
    vi.stubEnv("YOOKASSA_SECRET_KEY", "secret");
    vi.mocked(createOnlinePayment).mockResolvedValue({ id: "pay-1", confirmationUrl: "https://pay.example/1" } as never);

    await createBooking(null, guestInput);

    const data = vi.mocked(prisma.booking.create).mock.calls[0][0].data as { metadata: Record<string, unknown> };
    expect(data.metadata.email).toBe("guest@example.com");
    expect(createOnlinePayment).toHaveBeenCalledWith(
      expect.objectContaining({ customerEmail: "guest@example.com", customerPhone: "+79001234567" })
    );
  });
});

describe("createBookingPayment — повторный запрос ссылки", () => {
  beforeEach(() => {
    vi.stubEnv("YOOKASSA_SHOP_ID", "shop");
    vi.stubEnv("YOOKASSA_SECRET_KEY", "secret");
    vi.mocked(createOnlinePayment).mockReset();
    vi.mocked(createOnlinePayment).mockResolvedValue({ id: "pay-new", confirmationUrl: "https://pay/new" } as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(
      mockBooking({ status: "PENDING", metadata: { totalPrice: "2000.00" } }) as never
    );
  });
  afterEach(() => vi.unstubAllEnvs());

  it("возвращает действующую ссылку на ту же сумму, а не создаёт вторую", async () => {
    vi.mocked(prisma.payment.findFirst).mockResolvedValue({
      id: "pay-old", confirmationUrl: "https://pay/old", amount: "2000.00",
    } as never);

    expect(await createBookingPayment("booking-1")).toEqual({ id: "pay-old", confirmationUrl: "https://pay/old" });
    expect(prisma.payment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ subjectId: "booking-1", amount: 2000 }) })
    );
    expect(createOnlinePayment).not.toHaveBeenCalled();
  });

  it("прежняя ссылка истекла — создаёт новую", async () => {
    vi.mocked(prisma.payment.findFirst).mockResolvedValue(null);

    expect(await createBookingPayment("booking-1")).toEqual({ id: "pay-new", confirmationUrl: "https://pay/new" });
  });
});

describe("rescheduleBookingByClient — уведомление", () => {
  it("передаёт прежние дату и время и разницу в цене", async () => {
    const booking = mockBooking({
      status: "CONFIRMED", date: new Date("2030-06-17"),
      startTime: new Date("2030-06-17T12:00:00+03:00"), endTime: new Date("2030-06-17T16:00:00+03:00"),
      metadata: { totalPrice: "2000.00" },
    });
    vi.mocked(prisma.booking.findFirst).mockImplementation(((args: { where: { id: unknown } }) =>
      Promise.resolve(typeof args.where.id === "string" ? booking : null)) as never);
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.update).mockResolvedValue(booking as never);

    await rescheduleBookingByClient("booking-1", { date: "2030-06-18", startTime: "13:00", endTime: "18:00" });

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "booking.rescheduled",
        data: expect.objectContaining({
          date: "2030-06-18", startTime: "13:00", endTime: "18:00",
          oldDate: "2030-06-17", oldStartTime: "12:00", oldEndTime: "16:00",
          priceDelta: 500,
        }),
      })
    );
  });
});

describe("cancelBooking — только предстоящая бронь", () => {
  it.each(["CHECKED_IN", "NO_SHOW"])("из %s клиент отменить не может", async (status) => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(mockBooking({ status }) as never);

    await expect(cancelBooking("booking-1", "user-1", undefined, true)).rejects.toMatchObject({
      code: "INVALID_STATUS_TRANSITION",
    });
    expect(prisma.booking.update).not.toHaveBeenCalled();
  });
});

describe("updateBookingStatus — заезд и неявка из общего списка статусов", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${FUTURE_DATE}T10:45:00`));
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking() as never);
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ["CHECKED_IN", "checkedInAt"],
    ["NO_SHOW", "noShowAt"],
  ] as const)("%s пишет отметку времени и не шлёт «бронь завершена»", async (status, mark) => {
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(mockBooking({ status: "CONFIRMED" }) as never);

    await updateBookingStatus("booking-1", status, "manager-1");

    expect(prisma.booking.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status, metadata: expect.objectContaining({ [mark]: expect.any(String) }) }),
      })
    );
    expect(enqueueNotification).not.toHaveBeenCalled();
  });

  it("заезд после неявки не проходит, если слот отдали другому", async () => {
    vi.mocked(prisma.booking.findFirst)
      .mockResolvedValueOnce(mockBooking({ status: "NO_SHOW" }) as never)
      .mockResolvedValueOnce(mockBooking({ status: "NO_SHOW" }) as never)
      .mockResolvedValueOnce(mockBooking({ id: "other" }) as never);

    await expect(updateBookingStatus("booking-1", "CHECKED_IN", "manager-1")).rejects.toMatchObject({
      code: "BOOKING_CONFLICT",
    });
  });
});

// ===== Буфер на уборку (#1067) =====

describe("cleaning buffer (#1067)", () => {
  type W = { id?: { not: string }; OR?: { startTime: { lt: Date }; endTime: { gt: Date } }[] };
  const conflictCall = () =>
    vi
      .mocked(prisma.booking.findFirst)
      .mock.calls.map((c) => c[0]!.where as W)
      .filter((w) => w.OR)
      .at(-1)!;
  const spanMin = (w: W) => (w.OR![0].startTime.lt.getTime() - w.OR![0].endTime.gt.getTime()) / 60_000;

  it("клиентская бронь беседки проверяет пересечение с запасом 60 минут", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    await createBooking("user-1", validBookingInput);

    const w = conflictCall();
    const [sh, sm] = validBookingInput.startTime.split(":").map(Number);
    const [eh, em] = validBookingInput.endTime.split(":").map(Number);
    expect(spanMin(w)).toBe(eh * 60 + em - (sh * 60 + sm) + 120);
  });

  it("клиентская бронь беседки отклоняется, если пересекается с буфером", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(mockBooking() as never);

    await expect(createBooking("user-1", validBookingInput)).rejects.toMatchObject({
      code: "BOOKING_CONFLICT",
    });
  });

  it("перенос клиентом тоже учитывает буфер", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockImplementation(((args: { where: W }) =>
      Promise.resolve(args.where.OR ? null : mockBooking({ status: "CONFIRMED", metadata: {} }))) as never);
    vi.mocked(prisma.booking.update).mockResolvedValue(mockBooking() as never);

    await rescheduleBookingByClient("booking-1", {
      date: FUTURE_DATE,
      startTime: "12:00",
      endTime: "16:00",
    }).catch(() => undefined);

    const w = conflictCall();
    expect(w.id).toEqual({ not: "booking-1" });
    expect(spanMin(w)).toBe(4 * 60 + 120);
  });

  it("админ может поставить бронь в буфер: проверка строгая", async () => {
    vi.mocked(prisma.resource.findFirst).mockResolvedValue(mockResource() as never);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.booking.create).mockResolvedValue(mockBooking() as never);

    await createAdminBooking("admin-1", validAdminInput).catch(() => undefined);

    const w = conflictCall();
    const [sh, sm] = validAdminInput.startTime.split(":").map(Number);
    const [eh, em] = validAdminInput.endTime.split(":").map(Number);
    expect(spanMin(w)).toBe(eh * 60 + em - (sh * 60 + sm));
  });
});
