import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    broadcastCampaign: {
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
      findMany: vi.fn(),
    },
    outgoingNotification: { findMany: vi.fn() },
  },
}));

vi.mock("@/modules/notifications/dispatch/dispatcher", () => ({
  dispatch: vi.fn(),
}));

vi.mock("../segments", () => ({
  SEGMENT_RESOLVERS: {
    all_verified_users: vi.fn(),
    active_office_tenants: vi.fn(),
    ps_park_guests_90d: vi.fn(),
    gazebo_guests_180d: vi.fn(),
  },
}));

vi.mock("@/lib/logger", () => ({ logAudit: vi.fn(), log: { error: vi.fn() } }));

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { dispatch } from "@/modules/notifications/dispatch/dispatcher";
import { logAudit } from "@/lib/logger";
import { SEGMENT_RESOLVERS } from "../segments";
import { BROADCAST_STALLED_MS, createBroadcast, DuplicateBroadcastError } from "../broadcast";
import type { BroadcastInput } from "../validation";

/** Как в маршруте: кампания создана, затем фоновая часть. */
const broadcastToSegment = async (input: BroadcastInput, createdBy: string) =>
  (await createBroadcast(input, createdBy)).run();

const mockCampaign = { id: "camp-1", segmentKey: "all_verified_users", total: 2, sent: 0, failed: 0, status: "running", payload: {}, createdBy: "admin-1", createdAt: new Date(), eventType: "BROADCAST" };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.broadcastCampaign.create).mockResolvedValue(mockCampaign as never);
  vi.mocked(prisma.broadcastCampaign.update).mockResolvedValue({} as never);
  vi.mocked(prisma.broadcastCampaign.updateMany).mockResolvedValue({ count: 1 });
  vi.mocked(prisma.broadcastCampaign.findMany).mockResolvedValue([]);
});

describe("broadcastToSegment", () => {
  it("queues messages for all users in segment", async () => {
    vi.mocked(SEGMENT_RESOLVERS.all_verified_users).mockResolvedValueOnce(["u-1", "u-2"]);
    vi.mocked(dispatch).mockResolvedValue({ status: "queued", outgoingId: "n-1" } as never);

    const result = await broadcastToSegment(
      { segmentKey: "all_verified_users", title: "Test", body: "Hello" },
      "admin-1"
    );

    expect(result.total).toBe(2);
    expect(result.sent).toBe(2);
    expect(result.failed).toBe(0);
    expect(dispatch).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "u-1", eventType: "BROADCAST" })
    );
  });

  it("counts skipped dispatches as failed", async () => {
    vi.mocked(SEGMENT_RESOLVERS.all_verified_users).mockResolvedValueOnce(["u-1", "u-2"]);
    vi.mocked(dispatch)
      .mockResolvedValueOnce({ status: "queued", outgoingId: "n-1" } as never)
      .mockResolvedValueOnce({ status: "skipped", reason: "no available channel" } as never);

    const result = await broadcastToSegment(
      { segmentKey: "all_verified_users", title: "T", body: "B" },
      "admin-1"
    );

    expect(result.sent).toBe(1);
    expect(result.failed).toBe(1);
  });

  it("marks campaign as completed at end", async () => {
    vi.mocked(SEGMENT_RESOLVERS.all_verified_users).mockResolvedValueOnce(["u-1"]);
    vi.mocked(dispatch).mockResolvedValue({ status: "queued", outgoingId: "n-1" } as never);

    await broadcastToSegment(
      { segmentKey: "all_verified_users", title: "T", body: "B" },
      "admin-1"
    );

    const lastUpdate = vi.mocked(prisma.broadcastCampaign.update).mock.calls.at(-1)?.[0] as { data: { status: string } };
    expect(lastUpdate?.data?.status).toBe("completed");
  });

  it("returns empty result for empty segment", async () => {
    vi.mocked(SEGMENT_RESOLVERS.all_verified_users).mockResolvedValueOnce([]);
    const result = await broadcastToSegment(
      { segmentKey: "all_verified_users", title: "T", body: "B" },
      "admin-1"
    );
    expect(result.total).toBe(0);
    expect(result.sent).toBe(0);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("logs audit event on broadcast.create", async () => {
    vi.mocked(SEGMENT_RESOLVERS.all_verified_users).mockResolvedValueOnce(["u-1"]);
    vi.mocked(dispatch).mockResolvedValue({ status: "queued", outgoingId: "n-1" } as never);

    await broadcastToSegment(
      { segmentKey: "all_verified_users", title: "T", body: "B" },
      "admin-1"
    );

    expect(logAudit).toHaveBeenCalledWith(
      "admin-1",
      "broadcast.create",
      "BroadcastCampaign",
      "camp-1",
      expect.objectContaining({ segmentKey: "all_verified_users" })
    );
  });
});

describe("createBroadcast — фон и повторы", () => {
  const input: BroadcastInput = { segmentKey: "all_verified_users", title: "Праздники", body: "Работаем до 18:00" };
  const earlier = (overrides: Record<string, unknown>) => ({
    id: "camp-old",
    segmentKey: "all_verified_users",
    // jsonb возвращает ключи в другом порядке, чем их записали.
    payload: { body: "Работаем до 18:00", title: "Праздники" },
    status: "completed",
    createdAt: new Date(),
    ...overrides,
  });

  beforeEach(() => {
    vi.mocked(SEGMENT_RESOLVERS.all_verified_users).mockResolvedValue(["u-1", "u-2"]);
    vi.mocked(dispatch).mockResolvedValue({ status: "queued", outgoingId: "n-1" } as never);
  });

  it("до ответа только создаёт кампанию — получателей обходит уже run", async () => {
    const { campaign, run } = await createBroadcast(input, "admin-1");
    expect(campaign).toEqual({ campaignId: "camp-1", total: 2, sent: 0, failed: 0 });
    expect(dispatch).not.toHaveBeenCalled();
    await run();
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["только что завершённая", { status: "completed" }],
    ["ещё идущая", { status: "running", createdAt: new Date(Date.now() - 15 * 60_000) }],
  ])("та же рассылка, %s: повтор отклонён, никому не уходит", async (_label, overrides) => {
    vi.mocked(prisma.broadcastCampaign.findMany).mockResolvedValue([earlier(overrides)] as never);
    await expect(createBroadcast(input, "admin-1")).rejects.toBeInstanceOf(DuplicateBroadcastError);
    expect(prisma.broadcastCampaign.create).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("два одновременных запроса: второй упирается в тот же id кампании", async () => {
    vi.mocked(prisma.broadcastCampaign.create).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "test" }),
    );
    await expect(createBroadcast(input, "admin-1")).rejects.toBeInstanceOf(DuplicateBroadcastError);
  });

  it("другой текст или давняя рассылка не мешают отправить", async () => {
    vi.mocked(prisma.broadcastCampaign.findMany).mockResolvedValue([
      earlier({ payload: { title: "Праздники", body: "Работаем до 20:00" } }),
      earlier({ createdAt: new Date(Date.now() - 60 * 60_000) }),
    ] as never);
    await createBroadcast(input, "admin-1");
    expect(prisma.broadcastCampaign.create).toHaveBeenCalledTimes(1);
  });

  it("сбой посреди рассылки помечает кампанию прерванной, а не «в процессе» навсегда", async () => {
    vi.mocked(dispatch).mockReset().mockResolvedValueOnce({ status: "queued" } as never).mockRejectedValueOnce(new Error("db down"));
    await broadcastToSegment(input, "admin-1");
    expect(vi.mocked(prisma.broadcastCampaign.update).mock.calls.at(-1)![0].data).toEqual({ status: "failed", sent: 1, failed: 0 });
  });

  it.each([
    ["прерванную сбоем", { status: "failed" }],
    ["брошенную перезапуском", { status: "running", createdAt: new Date(Date.now() - BROADCAST_STALLED_MS - 60_000) }],
  ])("повтор продолжает %s: уже получившим второй раз не шлёт", async (_label, overrides) => {
    vi.mocked(prisma.broadcastCampaign.findMany).mockResolvedValue([earlier(overrides)] as never);
    vi.mocked(prisma.outgoingNotification.findMany).mockResolvedValue([{ userId: "u-1" }] as never);

    const result = await broadcastToSegment(input, "admin-1");

    expect(prisma.broadcastCampaign.create).not.toHaveBeenCalled();
    expect(vi.mocked(dispatch).mock.calls.map(([event]) => [event.userId, event.entityId])).toEqual([["u-2", "camp-old"]]);
    expect(result).toEqual({ campaignId: "camp-old", total: 2, sent: 2, failed: 0 });
  });

  it("прерванную рассылку продолжает только один из двух запросов", async () => {
    vi.mocked(prisma.broadcastCampaign.findMany).mockResolvedValue([earlier({ status: "failed" })] as never);
    vi.mocked(prisma.broadcastCampaign.updateMany).mockResolvedValue({ count: 0 });
    await expect(createBroadcast(input, "admin-1")).rejects.toBeInstanceOf(DuplicateBroadcastError);
  });
});
