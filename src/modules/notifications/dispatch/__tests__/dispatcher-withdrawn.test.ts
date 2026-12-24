import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    outgoingNotification: {
      findMany: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    },
    user: { findMany: vi.fn() },
    systemEvent: { create: vi.fn() },
  },
}));
vi.mock("../channels", () => ({ bootstrapChannels: vi.fn() }));
vi.mock("../../tracking/link-service", () => ({ ensureLinksForDelivery: vi.fn().mockResolvedValue([]) }));
vi.mock("@/modules/telegram-link/bot-contact", () => ({ recordDeliveryProof: vi.fn(), recordBotBlocked: vi.fn() }));

import { prisma } from "@/lib/db";
import { toSnapshotRow, type StaffFixture } from "../../__tests__/helpers/staff-fixture";
import { ChannelRegistry } from "../channel-registry";
import { processOutgoing } from "../dispatcher";

const send = vi.fn();
const HOUR = 3_600_000;

function queued(overrides: Record<string, unknown> = {}) {
  return {
    id: "o1", userId: "u1", eventType: "booking.created", entityType: "gazebos", entityId: "b1",
    channelId: "tg", channel: { id: "tg", kind: "TELEGRAM", address: "555" },
    payload: { title: "Новая бронь", body: "Иван · +7 999 000-00-00" },
    status: "DEFERRED", attempts: 0, maxAttempts: 3,
    scheduledFor: new Date(Date.now() - 1000), createdAt: new Date(Date.now() - 8 * HOUR),
    triedChannelIds: [], fallbackOfId: null, dedupKey: "d",
    ...overrides,
  };
}

async function deliver(staff: StaffFixture | null, overrides?: Record<string, unknown>) {
  vi.mocked(prisma.outgoingNotification.findMany).mockResolvedValue([queued(overrides)] as never);
  vi.mocked(prisma.user.findMany).mockResolvedValue((staff ? [toSnapshotRow(staff)] : []) as never);
  return processOutgoing();
}

beforeEach(() => {
  vi.clearAllMocks();
  ChannelRegistry.reset();
  ChannelRegistry.register({ kind: "TELEGRAM", isAvailable: () => true, send } as never);
  send.mockResolvedValue({ ok: true });
});

describe("отложенное служебное сообщение перед отправкой перепроверяет доступ", () => {
  it.each<[string, StaffFixture | null]>([
    ["исключён из команды", { id: "u1", role: "USER" }],
    ["снят раздел", { id: "u1", role: "MANAGER", grants: ["cafe"] }],
    ["сам отключил событие", { id: "u1", role: "MANAGER", grants: ["gazebos"], prefs: { "booking.created": false } }],
    ["аккаунт удалён", null],
  ])("%s — контакты клиента не уходят", async (_label, staff) => {
    expect(await deliver(staff)).toMatchObject({ sent: 0, skipped: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(prisma.outgoingNotification.update).toHaveBeenCalledWith({
      where: { id: "o1" },
      data: expect.objectContaining({ status: "SKIPPED", failureCode: "WITHDRAWN" }),
    });
    // «Пролежало больше суток» — про другое, лишней тревоги нет.
    expect(prisma.systemEvent.create).not.toHaveBeenCalled();
  });

  it("доступ на месте — доставляет", async () => {
    expect(await deliver({ id: "u1", role: "MANAGER", grants: ["gazebos"] })).toMatchObject({ sent: 1 });
  });

  it("раздел события неизвестен (лид Авито, entityType Task): менеджер направления получает", async () => {
    const lead = { eventType: "avito.lead.new", entityType: "Task" };
    expect(await deliver({ id: "u1", role: "MANAGER", assignments: ["gazebos"] }, lead)).toMatchObject({ sent: 1 });
    expect(await deliver({ id: "u1", role: "USER" }, lead)).toMatchObject({ sent: 0, skipped: 1 });
  });

  it("рассылка клиентам и свежие сообщения не проверяются", async () => {
    await deliver(null, { eventType: "BROADCAST" });
    await deliver(null, { createdAt: new Date() });
    expect(prisma.user.findMany).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
