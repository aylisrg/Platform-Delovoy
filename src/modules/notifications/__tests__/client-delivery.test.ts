import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    module: { findUnique: vi.fn().mockResolvedValue(null) },
    notificationLog: { create: vi.fn(), findFirst: vi.fn() },
    notificationPreference: { findUnique: vi.fn().mockResolvedValue(null) },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/telegram/client", () => ({ telegramApi: vi.fn() }));
vi.mock("../channels/email", () => ({
  emailAdapter: {
    channel: "EMAIL",
    send: vi.fn(),
    sendHtml: vi.fn(),
    resolveRecipient: (u: { email: string | null }) => u.email,
  },
}));
vi.mock("../dispatch/dispatcher", () => ({ dispatch: vi.fn() }));

import { prisma } from "@/lib/db";
import { telegramApi } from "@/lib/telegram/client";
import { emailAdapter } from "../channels/email";
import { notify } from "../service";
import type { NotificationEvent } from "../types";

type LogRow = { entityId: string; eventType: string; channel: string; status: string; message: string; createdAt: Date };
let logs: LogRow[] = [];

const moved = (startTime: string, endTime: string, old: Record<string, unknown> = {}): NotificationEvent => ({
  type: "booking.rescheduled",
  moduleSlug: "gazebos",
  entityId: "bk-1",
  userId: "u-1",
  staffAudience: "none",
  data: { resourceName: "Беседка №3", date: "2027-01-10", startTime, endTime, ...old },
});

const sendHtml = vi.mocked(emailAdapter.sendHtml!);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
  logs = [];
  vi.mocked(prisma.notificationLog.create).mockImplementation((async ({ data }: { data: LogRow }) => {
    logs.push({ ...data, createdAt: new Date() });
    return data;
  }) as never);
  // Настоящая семантика where: поля совпали, createdAt не раньше окна.
  vi.mocked(prisma.notificationLog.findFirst).mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
    const { createdAt, ...equal } = where as { createdAt?: { gte: Date } } & Record<string, unknown>;
    return (
      logs.find(
        (row) =>
          Object.entries(equal).every(([key, value]) => row[key as keyof LogRow] === value) &&
          (!createdAt || row.createdAt >= createdAt.gte),
      ) ?? null
    );
  }) as never);
  vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "u-1", telegramId: null, email: "guest@mail.ru" } as never);
  sendHtml.mockResolvedValue({ success: true });
});

describe("письмо о переносе", () => {
  it("второй перенос той же брони доходит с новым временем", async () => {
    await notify(moved("10:00", "14:00"));
    await notify(moved("15:00", "19:00"));

    expect(sendHtml).toHaveBeenCalledTimes(2);
    expect(sendHtml.mock.calls[1][3]).toContain("15:00–19:00");
  });

  it("повтор того же события сразу следом письмо не дублирует", async () => {
    await notify(moved("10:00", "14:00"));
    await notify(moved("10:00", "14:00"));
    expect(sendHtml).toHaveBeenCalledTimes(1);
  });

  it("без прежнего времени в событии строка «Было» не печатается", async () => {
    await notify(moved("10:00", "14:00"));
    const [, , html, text] = sendHtml.mock.calls[0];
    expect(text).toContain("Новое время:");
    expect(`${html}${text}`).not.toMatch(/undefined|Было/);

    await notify(moved("16:00", "20:00", { oldDate: "2027-01-09", oldStartTime: "10:00", oldEndTime: "14:00" }));
    expect(sendHtml.mock.calls[1][3]).toContain("Было: сб, 9 января · 10:00–14:00 МСК");
  });
});

describe("остальные письма по-прежнему уходят один раз на бронь", () => {
  it("повторное подтверждение с другим текстом — дубль", async () => {
    const confirmed: NotificationEvent = { ...moved("10:00", "14:00"), type: "booking.confirmed" };
    await notify(confirmed);
    await notify({ ...confirmed, data: { ...confirmed.data, startTime: "11:00" } });
    expect(sendHtml).toHaveBeenCalledTimes(1);
  });
});

describe("запасное письмо, когда Telegram отказал", () => {
  beforeEach(() => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "u-1", telegramId: "777", email: "guest@mail.ru" } as never);
  });

  it("бот заблокирован → письмо, в журнале обе попытки", async () => {
    vi.mocked(telegramApi).mockResolvedValue({
      ok: false, status: 403, description: "Forbidden: bot was blocked by the user", retryable: false, transportError: false,
    });
    await notify(moved("10:00", "14:00"));

    expect(telegramApi).toHaveBeenCalledTimes(1);
    expect(sendHtml).toHaveBeenCalledTimes(1);
    expect(logs.map((l) => [l.channel, l.status])).toEqual([["TELEGRAM", "FAILED"], ["EMAIL", "SENT"]]);
  });

  it("соединение не открылось → повтор, затем письмо", async () => {
    vi.mocked(telegramApi).mockResolvedValue({
      ok: false, description: "fetch failed (ECONNREFUSED)", retryable: true, transportError: true, notSubmitted: true,
    });
    await notify(moved("10:00", "14:00"));
    expect(telegramApi).toHaveBeenCalledTimes(2);
    expect(sendHtml).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["таймаут", { ok: false as const, description: "Timeout after 15000ms", retryable: true, transportError: true }],
    ["502 от релея", { ok: false as const, status: 502, description: "HTTP 502", retryable: true, transportError: false }],
  ])("%s: сообщение могло дойти — ни повтора, ни письма", async (_label, failure) => {
    vi.mocked(telegramApi).mockResolvedValue(failure);
    await notify(moved("10:00", "14:00"));
    expect(telegramApi).toHaveBeenCalledTimes(1);
    expect(sendHtml).not.toHaveBeenCalled();
  });

  it("доставлено в Telegram → письма нет", async () => {
    vi.mocked(telegramApi).mockResolvedValue({ ok: true, result: {}, status: 200 });
    await notify(moved("10:00", "14:00"));
    expect(sendHtml).not.toHaveBeenCalled();
  });
});

describe("оплата уже отменённой брони", () => {
  it.each([
    ["Telegram", { telegramId: "777", email: null }],
    ["письмо", { telegramId: null, email: "guest@mail.ru" }],
  ])("клиент с аккаунтом узнаёт об отмене и о возврате (%s)", async (_label, contacts) => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: "u-1", ...contacts } as never);
    vi.mocked(telegramApi).mockResolvedValue({ ok: true, result: {}, status: 200 });
    vi.mocked(emailAdapter.send).mockResolvedValue({ success: true });

    // Ровно то событие, которое ставит payments/service.ts markSucceeded.
    await notify({
      type: "payment.succeeded",
      moduleSlug: "gazebos",
      entityId: "pay-1",
      userId: "u-1",
      staffAudience: "none",
      data: { amount: "4 000,00", description: "Беседка №3", subjectType: "BOOKING", subjectId: "bk-1", bookingStatus: "CANCELLED" },
    });

    expect(logs).toHaveLength(1);
    expect(logs[0].message).toContain("Оплата получена, но бронь отменена");
    expect(logs[0].message).toContain("Деньги вернёт администратор: +7 (926) 900-81-20");
  });
});
