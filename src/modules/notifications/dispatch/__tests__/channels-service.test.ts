import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: { userNotificationChannel: { findUnique: vi.fn(), update: vi.fn() } },
}));
vi.mock("../channels", () => ({ bootstrapChannels: vi.fn() }));

import { prisma } from "@/lib/db";
import { ChannelRegistry } from "../channel-registry";
import { startVerification } from "../channels-service";

const send = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  ChannelRegistry.reset();
  ChannelRegistry.register({ kind: "EMAIL", isAvailable: () => true, send } as never);
  vi.mocked(prisma.userNotificationChannel.findUnique).mockResolvedValue({
    id: "c1", userId: "u1", kind: "EMAIL", address: "guest@mail.ru",
  } as never);
});

describe("startVerification", () => {
  it("код отправлен — подсказка с замаскированным адресом", async () => {
    send.mockResolvedValue({ ok: true });
    expect((await startVerification("u1", "c1")).hint).toBe("Код выслан на gu***@mail.ru");
  });

  it("канал отказал — ошибка, а не «код выслан»", async () => {
    send.mockResolvedValue({ ok: false, reason: "550 no such user", retryable: false });
    await expect(startVerification("u1", "c1")).rejects.toMatchObject({ code: "SEND_FAILED" });
  });
});
