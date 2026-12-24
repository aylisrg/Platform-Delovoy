import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    booking: { findMany: vi.fn() },
    notificationLog: { findFirst: vi.fn(), create: vi.fn(), createMany: vi.fn() },
    resource: { findUnique: vi.fn() },
    rentalContract: { findMany: vi.fn() },
    outgoingNotification: { findFirst: vi.fn() },
  },
}));

vi.mock("../queue", () => ({
  enqueueNotification: vi.fn(),
}));
vi.mock("@/modules/ps-park/service", () => ({
  getSessionAlertMinutes: vi.fn().mockResolvedValue(12),
}));
vi.mock("@/modules/telephony/daily-summary-service", () => ({
  processTelephonyDailySummaries: vi.fn().mockResolvedValue({ created: 0, skipped: 0 }),
}));

import { prisma } from "@/lib/db";
import { enqueueNotification } from "../queue";
import { processScheduledNotifications } from "../scheduler";
import { processTelephonyDailySummaries } from "@/modules/telephony/daily-summary-service";

function makeBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: "b1",
    userId: "u1",
    moduleSlug: "gazebos",
    resourceId: "r1",
    status: "CONFIRMED",
    date: new Date("2026-07-08T00:00:00"),
    startTime: new Date("2026-07-08T12:00:00"),
    endTime: new Date("2026-07-08T16:00:00"),
    user: { name: "Иванов" },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.rentalContract.findMany).mockResolvedValue([]);
  vi.mocked(prisma.notificationLog.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.notificationLog.create).mockResolvedValue({} as never);
  vi.mocked(prisma.notificationLog.createMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.outgoingNotification.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.resource.findUnique).mockResolvedValue({
    name: "Беседка №1",
  } as never);
});

describe("processBookingReminders", () => {
  it("runs the daily in-app summary in the existing scheduler", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([]);
    await processScheduledNotifications();
    expect(processTelephonyDailySummaries).toHaveBeenCalledTimes(1);
  });

  it("enqueues a reminder for a registered-user booking", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([
      makeBooking(),
    ] as never);

    await processScheduledNotifications();

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "booking.reminder",
        moduleSlug: "gazebos",
        entityId: "b1",
        userId: "u1",
        data: expect.objectContaining({
          resourceName: "Беседка №1",
          endTime: expect.any(String),
        }),
      })
    );
    // Маркер ставится и для брони клиента: его собственный лог может быть
    // SKIPPED (напоминания выключены) или FAILED (бот заблокирован).
    expect(prisma.notificationLog.createMany).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventType: "booking.reminder", recipient: "scheduler" }),
      skipDuplicates: true,
    });
  });

  it("enqueues a reminder for a guest booking and writes a SENT marker", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([
      makeBooking({ userId: null, user: null }),
    ] as never);

    await processScheduledNotifications();

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "booking.reminder",
        entityId: "b1",
        userId: undefined,
      })
    );
    expect(prisma.notificationLog.createMany).toHaveBeenCalledWith({
      data: expect.objectContaining({
        channel: "TELEGRAM",
        eventType: "booking.reminder",
        moduleSlug: "gazebos",
        entityId: "b1",
        recipient: "module-channel",
        status: "SENT",
      }),
      skipDuplicates: true,
    });
  });

  it("skips a booking whose reminder was already sent (idempotency)", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([
      makeBooking({ userId: null, user: null }),
    ] as never);
    vi.mocked(prisma.notificationLog.findFirst).mockResolvedValue({
      id: "log1",
    } as never);

    await processScheduledNotifications();

    expect(enqueueNotification).not.toHaveBeenCalled();
    expect(prisma.notificationLog.create).not.toHaveBeenCalled();
    expect(prisma.notificationLog.createMany).not.toHaveBeenCalled();
  });
});

/** Журнал в памяти с настоящей семантикой `id` + skipDuplicates и `where`. */
function useMemoryLog() {
  const rows: Array<Record<string, unknown> & { createdAt: Date }> = [];
  vi.mocked(prisma.notificationLog.createMany).mockImplementation((async ({ data }: { data: Record<string, unknown> }) => {
    if (rows.some((row) => row.id === data.id)) return { count: 0 };
    rows.push({ ...data, createdAt: new Date() });
    return { count: 1 };
  }) as never);
  vi.mocked(prisma.notificationLog.findFirst).mockImplementation((async ({ where }: { where: Record<string, unknown> }) => {
    const { createdAt, ...equal } = where as { createdAt?: { gte: Date } } & Record<string, unknown>;
    return (
      rows.find(
        (row) =>
          Object.entries(equal).every(([key, value]) => row[key] === value) &&
          (!createdAt || row.createdAt >= createdAt.gte)
      ) ?? null
    );
  }) as never);
  return rows;
}

const enqueued = (type: string) =>
  vi.mocked(enqueueNotification).mock.calls.map(([event]) => event).filter((event) => event.type === type);

describe("processBookingReminders — следующие прогоны крона", () => {
  const upcoming = (startTime: Date) => makeBooking({ startTime, endTime: new Date(startTime.getTime() + 4 * 3_600_000) });
  const onlyReminders = (booking: unknown) =>
    vi.mocked(prisma.booking.findMany).mockImplementation((async ({ where }: { where: { startTime?: unknown } }) =>
      where.startTime ? [booking] : []) as never);

  it("бронь клиента, до которого напоминание не доходит: канал смены получает один пост, а не каждые 5 минут", async () => {
    // Клиентского SENT-лога нет — в журнале только маркер планировщика.
    useMemoryLog();
    onlyReminders(upcoming(new Date(Date.now() + 50 * 60_000)));

    await processScheduledNotifications();
    await processScheduledNotifications();
    await processScheduledNotifications();

    expect(enqueued("booking.reminder")).toHaveLength(1);
  });

  it("после переноса на другой день напоминает о новом времени", async () => {
    const rows = useMemoryLog();
    rows.push({
      id: "old", entityId: "b1", eventType: "booking.reminder", status: "SENT",
      createdAt: new Date(Date.now() - 24 * 3_600_000),
    });
    onlyReminders(upcoming(new Date(Date.now() + 50 * 60_000)));

    await processScheduledNotifications();
    await processScheduledNotifications();

    expect(enqueued("booking.reminder")).toHaveLength(1);
  });
});

describe("processEndingSoonReminders", () => {
  it("alerts Play Park at the configured threshold and claims each end time once", async () => {
    const now = Date.now();
    const endTime = new Date(now + 9 * 60_000);
    const session = makeBooking({ moduleSlug: "ps-park", startTime: new Date(now - 3_600_000), endTime });
    const later = { ...session, id: "later", endTime: new Date(now + 15 * 60_000) };
    vi.mocked(prisma.booking.findMany)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([session, later] as never)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([session, later] as never);
    vi.mocked(prisma.notificationLog.createMany).mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    await processScheduledNotifications();
    await processScheduledNotifications();

    expect(prisma.notificationLog.createMany).toHaveBeenCalledTimes(2);
    expect(prisma.notificationLog.createMany).toHaveBeenCalledWith({
      data: expect.objectContaining({ id: `ps-park:ending:b1:${endTime.toISOString()}` }),
      skipDuplicates: true,
    });
    const alerts = vi.mocked(enqueueNotification).mock.calls.filter(([event]) => event.type === "booking.ending_soon");
    expect(alerts).toHaveLength(1);
    expect(alerts[0][0]).toMatchObject({ moduleSlug: "ps-park", entityId: "b1" });
  });

  it("enqueues booking.ending_soon for a gazebo booking ending within the hour", async () => {
    vi.mocked(prisma.booking.findMany)
      .mockResolvedValueOnce([] as never) // start-time reminders — none
      .mockResolvedValueOnce([
        makeBooking({ clientName: "Пётр", clientPhone: "+79990001122" }),
      ] as never); // ending-soon scan

    await processScheduledNotifications();

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "booking.ending_soon",
        moduleSlug: "gazebos",
        entityId: "b1",
        data: expect.objectContaining({
          endTime: expect.any(String),
          clientName: "Пётр",
          bookingId: "b1",
        }),
      })
    );
  });

  it("writes a SENT marker for guest bookings so the channel isn't re-posted", async () => {
    vi.mocked(prisma.booking.findMany)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([
        makeBooking({ userId: null, user: null }),
      ] as never);

    await processScheduledNotifications();

    expect(prisma.notificationLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        eventType: "booking.ending_soon",
        entityId: "b1",
        status: "SENT",
      }),
    });
  });
});

describe("processEndingSoonReminders — маркер для любой брони", () => {
  it("пишет маркер и для брони клиента с аккаунтом: иначе сотрудники получали бы дубль каждые 5 минут", async () => {
    vi.mocked(prisma.booking.findMany)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([makeBooking()] as never);

    await processScheduledNotifications();

    expect(prisma.notificationLog.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ eventType: "booking.ending_soon", entityId: "b1", recipient: "scheduler", status: "SENT" }),
    });
  });

  it("не ставит повторно, если маркер уже есть", async () => {
    vi.mocked(prisma.booking.findMany)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([makeBooking()] as never);
    vi.mocked(prisma.notificationLog.findFirst).mockResolvedValue({ id: "l1" } as never);

    await processScheduledNotifications();

    expect(enqueueNotification).not.toHaveBeenCalledWith(expect.objectContaining({ type: "booking.ending_soon" }));
  });
});

describe("processContractExpiryAlerts", () => {
  function makeContract(overrides: Record<string, unknown> = {}) {
    return {
      id: "c1",
      parkSlug: "delovoy",
      endDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000),
      monthlyRate: { toString: () => "50000" },
      tenant: { companyName: "ООО Тест" },
      office: { number: "101" },
      ...overrides,
    };
  }

  const DAY = 24 * 60 * 60 * 1000;

  it("без получателей алерт ставится раз в день, а не каждые 5 минут", async () => {
    useMemoryLog();
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.rentalContract.findMany).mockResolvedValue([makeContract()] as never);

    await processScheduledNotifications();
    await processScheduledNotifications();

    expect(enqueued("contract.expiring")).toHaveLength(1);
  });

  it("продлённый договор: алерт о прежнем сроке не глушит новый", async () => {
    const rows = useMemoryLog();
    rows.push({
      id: "old", entityId: "c1", eventType: "contract.expiring", status: "SENT",
      createdAt: new Date(Date.now() - 340 * DAY),
    });
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.rentalContract.findMany).mockResolvedValue([makeContract()] as never);

    await processScheduledNotifications();
    expect(enqueued("contract.expiring")).toHaveLength(1);

    // Уже отправленный алерт об этом же сроке повтор по-прежнему не допускает.
    vi.mocked(enqueueNotification).mockClear();
    rows.length = 0;
    rows.push({
      id: "sent", entityId: "c1", eventType: "contract.expiring", status: "SENT",
      createdAt: new Date(Date.now() - 2 * DAY),
    });
    await processScheduledNotifications();
    expect(enqueued("contract.expiring")).toHaveLength(0);
  });

  it("договор «НеДелового» уходит под своим разделом, а не «Арендой»", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.rentalContract.findMany).mockResolvedValue([
      makeContract(),
      makeContract({ id: "c2", parkSlug: "nedelovoy" }),
    ] as never);

    await processScheduledNotifications();

    expect(enqueued("contract.expiring").map((event) => [event.entityId, event.moduleSlug])).toEqual([
      ["c1", "rental"],
      ["c2", "nedelovoy"],
    ]);
  });

  it("ставит алерт, если договор ещё не уведомлялся", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.rentalContract.findMany).mockResolvedValue([makeContract()] as never);

    await processScheduledNotifications();

    expect(enqueueNotification).toHaveBeenCalledWith(
      expect.objectContaining({ type: "contract.expiring", entityId: "c1" })
    );
  });

  it("не ставит повторно, если алерт уже в очереди dispatch (нет NotificationLog)", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([] as never);
    vi.mocked(prisma.rentalContract.findMany).mockResolvedValue([makeContract()] as never);
    vi.mocked(prisma.outgoingNotification.findFirst).mockResolvedValue({ id: "o1" } as never);

    await processScheduledNotifications();

    expect(enqueueNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "contract.expiring" })
    );
    expect(prisma.outgoingNotification.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          entityId: "c1",
          eventType: "contract.expiring",
          status: { in: ["PENDING", "DEFERRED", "SENT", "FAILED"] },
        }),
      })
    );
  });
});
