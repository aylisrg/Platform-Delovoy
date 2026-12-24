import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Payment } from "@prisma/client";

vi.mock("@/modules/notifications/queue", () => ({
  enqueueNotification: vi.fn(),
}));


vi.mock("@/modules/inventory/service", () => ({
  sellAvailableBookingItems: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    booking: { findUnique: vi.fn(), update: vi.fn() },
    resource: { findUnique: vi.fn() },
    user: { findUnique: vi.fn() },
    offerVersion: { findUnique: vi.fn() },
  },
}));

const mockSendEmail = vi.fn().mockResolvedValue({ success: true });
vi.mock("@/modules/notifications/channels/email", () => ({
  sendTransactionalEmail: (...args: unknown[]) => mockSendEmail(...args),
}));

vi.mock("@/lib/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), critical: vi.fn() },
}));

import { prisma } from "@/lib/db";
import { enqueueNotification } from "@/modules/notifications/queue";
import { log } from "@/lib/logger";
import { sellAvailableBookingItems } from "@/modules/inventory/service";
import {
  afterBookingPaymentSucceeded,
  onBookingPaymentCanceled,
  onBookingPaymentSucceeded,
} from "../booking";

function payment(overrides: Partial<Payment> = {}): Payment {
  return {
    id: "pay1",
    subjectType: "BOOKING",
    subjectId: "book1",
    moduleSlug: "gazebos",
    amount: 1500 as never,
    userId: "u1",
    ...overrides,
  } as Payment;
}

function booking(overrides: Record<string, unknown> = {}) {
  return {
    id: "book1",
    moduleSlug: "gazebos",
    status: "CONFIRMED",
    resourceId: "res1",
    userId: "u1",
    clientName: "Иванов",
    clientPhone: null,
    date: new Date("2026-07-15T00:00:00.000Z"),
    startTime: new Date("2026-07-15T10:00:00.000Z"),
    endTime: new Date("2026-07-15T14:00:00.000Z"),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUTH_SECRET = "test-secret";
  process.env.NEXT_PUBLIC_APP_URL = "https://delovoy-park.ru";
  mockSendEmail.mockResolvedValue({ success: true });
  vi.mocked(prisma.resource.findUnique).mockResolvedValue({
    name: "Беседка №1",
  } as never);
  vi.mocked(prisma.offerVersion.findUnique).mockResolvedValue({
    number: 1,
    slug: "v1",
  } as never);
});

describe("afterBookingPaymentSucceeded — эмит booking.paid", () => {
  it("gazebos CONFIRMED: шлёт и booking.confirmed (клиент), и booking.paid (канал)", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(booking() as never);

    await afterBookingPaymentSucceeded(payment());

    const types = vi.mocked(enqueueNotification).mock.calls.map((c) => c[0].type);
    expect(types).toContain("booking.confirmed");
    expect(types).toContain("booking.paid");

    const paid = vi
      .mocked(enqueueNotification)
      .mock.calls.find((c) => c[0].type === "booking.paid")![0];
    expect(paid.moduleSlug).toBe("gazebos");
    expect(paid.entityId).toBe("book1");
    expect(paid.data.bookingId).toBe("book1");
    expect(paid.data.amount).toContain("1"); // отформатированная сумма
    expect(paid.data.resourceName).toBe("Беседка №1");
  });

  it("ps-park: шлёт booking.paid, но НЕ booking.confirmed (статус не менялся)", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(
      booking({ moduleSlug: "ps-park", status: "CHECKED_IN" }) as never
    );

    await afterBookingPaymentSucceeded(payment({ moduleSlug: "ps-park" }));

    const types = vi.mocked(enqueueNotification).mock.calls.map((c) => c[0].type);
    expect(types).toContain("booking.paid");
    expect(types).not.toContain("booking.confirmed");

    const paid = vi
      .mocked(enqueueNotification)
      .mock.calls.find((c) => c[0].type === "booking.paid")![0];
    expect(paid.moduleSlug).toBe("ps-park");
  });

  it("бронь не найдена → ничего не шлёт", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(null as never);
    await afterBookingPaymentSucceeded(payment());
    expect(enqueueNotification).not.toHaveBeenCalled();
  });
});

// === ПИСЬМО-ПОДТВЕРЖДЕНИЕ (ТЗ §7) ===

describe("afterBookingPaymentSucceeded — письмо-подтверждение", () => {
  const paidBooking = () =>
    booking({
      offerVersionId: "ov-1",
      metadata: {
        basePrice: "8400.00",
        totalPrice: "8800.00",
        items: [{ name: "Уголь", quantity: 1, price: "400.00" }],
      },
    });

  it("шлёт письмо на адрес из платежа", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(paidBooking() as never);

    await afterBookingPaymentSucceeded(payment({ customerEmail: "guest@example.com" }));

    expect(mockSendEmail).toHaveBeenCalledTimes(1);
    expect(mockSendEmail.mock.calls[0][0].to).toBe("guest@example.com");
  });

  it("ведёт на конкретную редакцию оферты, а не на /oferta", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(paidBooking() as never);

    await afterBookingPaymentSucceeded(payment({ customerEmail: "guest@example.com" }));

    const { html, text } = mockSendEmail.mock.calls[0][0];
    expect(html).toContain("/oferta/v/v1");
    expect(text).toContain("/oferta/v/v1");
    expect(html).toContain("редакции № 1");
  });

  it("несёт номер брони, позиции с ценами и итог", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(paidBooking() as never);

    await afterBookingPaymentSucceeded(payment({ customerEmail: "guest@example.com" }));

    const { subject, html } = mockSendEmail.mock.calls[0][0];
    expect(subject).toContain("БП-BOOK1");
    expect(html).toContain("Аренда беседки");
    expect(html).toContain("Уголь × 1");
    // toLocaleString("ru-RU") разделяет разряды неразрывным пробелом.
    expect(String(html).replace(/\u00a0/g, " ")).toContain("8 800 ₽");
  });

  it("несёт ссылку на управление бронью", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(paidBooking() as never);

    await afterBookingPaymentSucceeded(payment({ customerEmail: "guest@example.com" }));

    expect(mockSendEmail.mock.calls[0][0].html).toContain(
      "https://delovoy-park.ru/booking/"
    );
  });

  it("повторяет условия отмены с экрана оплаты дословно", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(paidBooking() as never);

    await afterBookingPaymentSucceeded(payment({ customerEmail: "guest@example.com" }));

    const { html } = mockSendEmail.mock.calls[0][0];
    const { buildCancellationSummary } = await import("@/modules/booking/cancellation-summary");
    for (const line of buildCancellationSummary().lines) {
      expect(html).toContain(line);
    }
  });

  it("без адреса письмо не шлёт и обработку платежа не роняет", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(paidBooking() as never);

    await expect(
      afterBookingPaymentSucceeded(payment({ customerEmail: null }))
    ).resolves.toBeUndefined();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("не шлёт письмо после оплаты счёта за игровую сессию", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(
      booking({ moduleSlug: "ps-park", status: "CHECKED_IN", offerVersionId: "ov-1" }) as never
    );

    await afterBookingPaymentSucceeded(
      payment({ moduleSlug: "ps-park", customerEmail: "guest@example.com" })
    );

    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("шлёт гостю письмо после предоплаты с игровым столом и офертой Плей Парка", async () => {
    vi.mocked(prisma.resource.findUnique).mockResolvedValue({ name: "Игровой стол №4" } as never);
    vi.mocked(prisma.offerVersion.findUnique).mockResolvedValue({ slug: "v2", number: 2 } as never);
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(booking({
      moduleSlug: "ps-park", userId: null, offerVersionId: "ps-offer-v2",
      metadata: {
        paymentPurpose: "reservation", paymentFlow: "online", totalPrice: "1500",
        basePrice: "1400", items: [{ skuName: "Напиток", quantity: 2, priceAtBooking: 50 }],
      },
    }) as never);
    await afterBookingPaymentSucceeded(payment({
      moduleSlug: "ps-park", userId: null, customerEmail: "guest@example.com",
      metadata: { paymentPurpose: "reservation" },
    }));

    expect(mockSendEmail).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      to: "guest@example.com", subject: expect.stringContaining("Плей Парк"),
      text: expect.stringContaining("https://delovoy-park.ru/ps-park/oferta/v2"),
    }));
    const { html, text } = mockSendEmail.mock.calls[0][0];
    expect(html).toContain("Игровой стол №4");
    expect(text).toContain("Напиток × 2 — 100 ₽");
    expect(text).toContain("+7 (985) 244-46-24");
    expect(html).not.toContain("/booking/");
    expect(enqueueNotification).toHaveBeenCalledWith(expect.objectContaining({
      type: "booking.created", staffAudience: "personal", data: expect.objectContaining({ paid: true }),
    }));
  });

  it("сообщает смене о поздней предоплате без подтверждения отменённого слота", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(booking({ moduleSlug: "ps-park", status: "CANCELLED" }) as never);
    await afterBookingPaymentSucceeded(payment({
      moduleSlug: "ps-park", customerEmail: "guest@example.com", metadata: { paymentPurpose: "reservation" },
    }));
    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(enqueueNotification).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      type: "booking.paid", data: expect.objectContaining({ bookingStatus: "CANCELLED", paymentPurpose: "reservation" }),
    }));
  });

  it("не шлёт письмо без привязки к редакции — его главный груз в ней", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(
      booking({ offerVersionId: null, metadata: { totalPrice: "8800.00" } }) as never
    );

    await afterBookingPaymentSucceeded(payment({ customerEmail: "guest@example.com" }));

    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("сбой отправки не роняет обработку платежа", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(paidBooking() as never);
    mockSendEmail.mockRejectedValue(new Error("SMTP down"));

    await expect(
      afterBookingPaymentSucceeded(payment({ customerEmail: "guest@example.com" }))
    ).resolves.toBeUndefined();
  });
});

describe("деньги пришли, а брони беседки уже нет", () => {
  const gone = [
    ["отменена", { status: "CANCELLED" }],
    ["неявка", { status: "NO_SHOW" }],
    ["удалена, статус прежний", { status: "PENDING", deletedAt: new Date() }],
  ] as const;

  it.each(gone)("%s: клиенту «оплачено» не уходит, смене — критичный сигнал", async (_name, state) => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(
      booking({ ...state, offerVersionId: "ov-1", metadata: {} }) as never
    );

    await afterBookingPaymentSucceeded(payment({ customerEmail: "guest@example.com" }));

    expect(mockSendEmail).not.toHaveBeenCalled();
    expect(enqueueNotification).not.toHaveBeenCalled();
    expect(log.critical).toHaveBeenCalledExactlyOnceWith(
      "payments",
      expect.stringMatching(/pay1.*book1/),
      { bookingId: "book1", paymentId: "pay1" }
    );
  });
});

it("предоплата удалённой брони Плей Парка: гостю ничего не подтверждаем, смена видит отмену", async () => {
  vi.mocked(prisma.booking.findUnique).mockResolvedValue(
    booking({ moduleSlug: "ps-park", status: "PENDING", deletedAt: new Date(), offerVersionId: "ov-1",
      metadata: { paymentPurpose: "reservation" } }) as never
  );

  await afterBookingPaymentSucceeded(
    payment({ moduleSlug: "ps-park", customerEmail: "guest@example.com", metadata: { paymentPurpose: "reservation" } })
  );

  expect(mockSendEmail).not.toHaveBeenCalled();
  expect(vi.mocked(enqueueNotification).mock.calls.map(([event]) => [event.type, event.data.bookingStatus]))
    .toEqual([["booking.paid", "CANCELLED"]]);
});

describe("эффекты платежа внутри транзакции", () => {
  function makeTx(row: Record<string, unknown>) {
    return {
      $executeRaw: vi.fn(),
      booking: {
        findUnique: vi.fn().mockResolvedValue(booking(row)),
        update: vi.fn(),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      payment: { findFirst: vi.fn().mockResolvedValue(null) },
      financialTransaction: { create: vi.fn() },
    };
  }

  it("поздняя оплата удалённой брони её не подтверждает, но деньги учтены", async () => {
    const tx = makeTx({ status: "PENDING", deletedAt: new Date(), metadata: {} });

    const result = await onBookingPaymentSucceeded(tx as never, payment());

    expect(result).toEqual({ bookingGone: true });
    expect(tx.booking.updateMany).not.toHaveBeenCalled();
    expect(tx.booking.update).toHaveBeenCalledWith({
      where: { id: "book1" },
      data: { metadata: { onlinePaidAmount: "1500.00", paymentId: "pay1" } },
    });
    expect(tx.financialTransaction.create).toHaveBeenCalledTimes(1);
  });

  it("товара нет на складе: оплата и подтверждение сохраняются, нехватка записана отдельно", async () => {
    const cola = { skuId: "s1", skuName: "Кола", quantity: 2, priceAtBooking: "100" };
    const coal = { skuId: "s2", skuName: "Уголь", quantity: 1, priceAtBooking: "400" };
    vi.mocked(sellAvailableBookingItems).mockResolvedValueOnce([cola]);
    const tx = makeTx({ status: "PENDING", deletedAt: null, metadata: { items: [cola, coal] } });

    expect(await onBookingPaymentSucceeded(tx as never, payment())).toEqual({ bookingGone: false });

    expect(tx.booking.updateMany.mock.calls[0][0].data.status).toBe("CONFIRMED");
    expect(tx.financialTransaction.create).toHaveBeenCalledTimes(1);
    expect(tx.booking.update).toHaveBeenCalledWith({
      where: { id: "book1" },
      // Не списанное не остаётся в items: иначе отмена «вернула» бы его на склад.
      data: { metadata: expect.objectContaining({ items: [coal], itemsShort: [cola], onlinePaidAmount: "1500.00" }) },
    });
  });

  it("о нехватке товара по оплаченной брони узнаёт администратор", async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue(
      booking({ metadata: { itemsShort: [{ skuId: "s1", skuName: "Кола", quantity: 2, priceAtBooking: "100" }] } }) as never,
    );
    await afterBookingPaymentSucceeded(payment());
    expect(log.error).toHaveBeenCalledWith("payments", expect.stringContaining("Кола × 2"), expect.anything());
  });

  it("отмена одного платежа не гасит бронь, пока жив другой", async () => {
    const tx = makeTx({ status: "PENDING", metadata: {} });
    tx.payment.findFirst.mockResolvedValue({ id: "pay2" });

    const result = await onBookingPaymentCanceled(tx as never, payment());

    expect(result).toEqual({ keptAlive: true });
    expect(tx.booking.updateMany).not.toHaveBeenCalled();
    expect(tx.payment.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: { not: "pay1" },
          subjectType: "BOOKING",
          subjectId: "book1",
          status: { in: ["PENDING", "WAITING_FOR_CAPTURE"] },
        },
      })
    );
  });

  it("последний незавершённый платёж отменён — бронь освобождает слот", async () => {
    const tx = makeTx({ status: "PENDING", metadata: {} });

    expect(await onBookingPaymentCanceled(tx as never, payment())).toEqual({ keptAlive: false });
    expect(tx.booking.updateMany).toHaveBeenCalledWith({
      where: { id: "book1", status: "PENDING" },
      data: { status: "CANCELLED", cancelReason: "Оплата не завершена" },
    });
  });
});
