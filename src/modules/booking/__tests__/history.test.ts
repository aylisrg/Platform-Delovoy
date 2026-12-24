import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    booking: { findFirst: vi.fn() },
    auditLog: { findMany: vi.fn() },
  },
}));

import { DISCOUNT_REASON_LABELS } from "../discount";
import { getBookingHistory } from "../history";
import { prisma } from "@/lib/db";

type MockPrisma = {
  booking: { findFirst: ReturnType<typeof vi.fn> };
  auditLog: { findMany: ReturnType<typeof vi.fn> };
};
const mp = prisma as unknown as MockPrisma;

const booking = {
  id: "bk-1",
  userId: "user-1",
  createdAt: new Date("2026-08-01T10:00:00.000Z"),
  clientName: "Ксения Шмакова",
};

function log(overrides: Record<string, unknown> = {}) {
  return {
    id: "log-1",
    action: "booking.status_change",
    userId: "mgr-1",
    createdAt: new Date("2026-08-13T12:00:00.000Z"),
    metadata: {},
    user: { name: "Менеджер Аня", email: "anya@example.com" },
    ...overrides,
  };
}

describe("getBookingHistory", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mp.booking.findFirst.mockResolvedValue(booking);
  });

  it("возвращает пустую ленту для чужого модуля, а не историю чужой брони", async () => {
    mp.booking.findFirst.mockResolvedValue(null);

    expect(await getBookingHistory("bk-1", "ps-park")).toEqual([]);
    expect(mp.auditLog.findMany).not.toHaveBeenCalled();
  });

  it("расшифровывает смену статуса в «было → стало» с причиной", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({
        metadata: {
          previousStatus: "CONFIRMED",
          newStatus: "CANCELLED",
          reason: "Гость отказался",
        },
      }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.label).toBe("Смена статуса");
    expect(entry.actor).toBe("Менеджер Аня");
    expect(entry.details).toContain("Подтверждена → Отменена");
    expect(entry.details).toContain("Причина: Гость отказался");
  });

  it("для завершения показывает сумму и разбивку по кассе (AC-3)", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({
        action: "booking.complete",
        metadata: { totalAmount: 8000, cashAmount: 5000, cardAmount: 3000 },
      }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.label).toBe("Бронь завершена");
    expect(entry.details.join(" ")).toContain("8");
    expect(entry.details.some((d) => d.startsWith("Наличные"))).toBe(true);
    expect(entry.details.some((d) => d.startsWith("Карта"))).toBe(true);
  });

  it("понимает и `session.*` от PS Park — исторические имена тех же событий", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({ action: "session.cancel", metadata: { reason: "Дубль" } }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "ps-park");

    expect(entry.label).toBe("Сессия отменена");
    expect(entry.details).toContain("Причина: Дубль");
  });

  it("для скидки показывает процент, сумму и причину", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({
        action: "booking.discount_applied",
        metadata: { discountPercent: 10, discountAmount: 800, discountReason: "loyalty" },
      }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.details).toContain("Скидка 10%");
    expect(entry.details).toContain("Причина: loyalty");
  });

  it("причину скидки показывает словами, а не кодом", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({ action: "booking.discount_applied", metadata: { discountReason: "permanent_client" } }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.details).toEqual([`Причина: ${DISCOUNT_REASON_LABELS.permanent_client}`]);
  });

  it("перенос беседки показывает прежние и новые дату и время", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({
        action: "booking.reschedule",
        metadata: {
          before: { date: "2026-08-13", startTime: "12:00", endTime: "16:00", resourceId: "r1" },
          after: { date: "2026-08-14", startTime: "13:00", endTime: "17:00", resourceId: "r1" },
        },
      }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.details).toEqual(["13-08-2026, 12:00–16:00 → 14-08-2026, 13:00–17:00"]);
  });

  it("перенос сессии Плей Парка — время в записи хранится в ISO, показываем московское", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({
        action: "booking.reschedule",
        metadata: {
          from: {
            date: "2026-08-13",
            startTime: "2026-08-13T12:00:00.000Z",
            endTime: "2026-08-13T14:00:00.000Z",
          },
          to: {
            date: "2026-08-14",
            startTime: "2026-08-14T13:00:00.000Z",
            endTime: "2026-08-14T15:00:00.000Z",
          },
        },
      }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "ps-park");

    expect(entry.details).toEqual(["13-08-2026, 15:00–17:00 → 14-08-2026, 16:00–18:00"]);
  });

  it("правка контакта без переноса не выглядит переносом на то же время", async () => {
    const slot = { date: "2026-08-13", startTime: "12:00", endTime: "16:00", resourceId: "r1" };
    mp.auditLog.findMany.mockResolvedValue([
      log({
        action: "booking.reschedule",
        metadata: { before: slot, after: slot, clientPhoneChanged: true },
      }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.details).toEqual(["Изменён телефон гостя"]);
  });

  it("автоматические действия подписаны «Система», а не именем крон-юзера", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({ action: "booking.auto_complete", metadata: { actor: "CRON" }, user: { name: "cron", email: null } }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.actor).toBe("Система");
  });

  it("дописывает создание брони, когда его нет в журнале", async () => {
    mp.auditLog.findMany.mockResolvedValue([log()]);

    const entries = await getBookingHistory("bk-1", "gazebos");

    const created = entries.at(-1);
    expect(created?.label).toBe("Бронь создана");
    expect(created?.at).toBe(booking.createdAt.toISOString());
  });

  it("не дублирует создание, если оно уже записано", async () => {
    mp.auditLog.findMany.mockResolvedValue([log({ action: "booking.create" })]);

    const entries = await getBookingHistory("bk-1", "gazebos");

    expect(entries.filter((e) => e.label === "Бронь создана")).toHaveLength(1);
  });

  it("показывает комментарий и email в записи о создании админом (issue #665)", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({
        action: "booking.admin_create",
        metadata: { comment: "VIP-гость", email: "guest@example.com" },
      }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.details).toContain("Комментарий: VIP-гость");
    expect(entry.details).toContain("Email: guest@example.com");
  });

  it("не показывает пустые Комментарий/Email, когда их нет в metadata (issue #665)", async () => {
    mp.auditLog.findMany.mockResolvedValue([log({ action: "booking.admin_create", metadata: {} })]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.details).toEqual([]);
  });

  it("не дублирует создание синтетической записью для брони, созданной админом (issue #670)", async () => {
    mp.auditLog.findMany.mockResolvedValue([log({ action: "booking.admin_create", metadata: {} })]);

    const entries = await getBookingHistory("bk-1", "gazebos");

    const creationEntries = entries.filter(
      (e) => e.action === "booking.admin_create" || e.action === "booking.create",
    );
    expect(creationEntries).toHaveLength(1);
    expect(entries[0].label).toBe("Бронь создана администратором");
  });

  it("восстановление читается как отдельное событие (AC-8)", async () => {
    mp.auditLog.findMany.mockResolvedValue([
      log({
        action: "booking.restore",
        metadata: { previousStatus: "COMPLETED", newStatus: "CONFIRMED", reason: "Ошибка смены" },
      }),
    ]);

    const [entry] = await getBookingHistory("bk-1", "gazebos");

    expect(entry.label).toBe("Бронь восстановлена");
    expect(entry.details).toContain("Завершена → Подтверждена");
  });
});
