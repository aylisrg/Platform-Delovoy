import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { after } = vi.hoisted(() => ({ after: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({ ...(await importOriginal<typeof import("next/server")>()), after }));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn().mockResolvedValue(null) }));
vi.mock("@/lib/permissions", () => ({
  getUserAdminAccess: vi.fn(),
  STRICT_ACCESS_MODULES: new Set(["nedelovoy"]),
}));
vi.mock("@/modules/notifications/cohorts/broadcast", () => ({
  createBroadcast: vi.fn(),
  getCampaigns: vi.fn(),
  DuplicateBroadcastError: class DuplicateBroadcastError extends Error {},
}));
import { auth } from "@/lib/auth";
import { getUserAdminAccess } from "@/lib/permissions";
import { createBroadcast, DuplicateBroadcastError } from "@/modules/notifications/cohorts/broadcast";
import { POST } from "../route";

const call = () =>
  POST(new NextRequest("https://example.test/api/notifications/broadcast", {
    method: "POST",
    body: JSON.stringify({ segmentKey: "all_verified_users", title: "Праздники", body: "Работаем до 18:00" }),
  }));

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth).mockResolvedValue({ user: { id: "owner", role: "SUPERADMIN" } } as never);
  vi.mocked(getUserAdminAccess).mockResolvedValue({ role: "SUPERADMIN", sections: ["notifications"] });
});

describe("POST /api/notifications/broadcast", () => {
  it("отвечает сразу, а получателей обходит после ответа", async () => {
    const run = vi.fn();
    const campaign = { campaignId: "c1", total: 500, sent: 0, failed: 0 };
    vi.mocked(createBroadcast).mockResolvedValue({ campaign, run });

    const res = await call();

    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual(campaign);
    expect(run).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledWith(run);
  });

  it("повтор той же рассылки — 409 с понятным текстом", async () => {
    vi.mocked(createBroadcast).mockRejectedValue(new DuplicateBroadcastError());
    const res = await call();
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("BROADCAST_DUPLICATE");
    expect(after).not.toHaveBeenCalled();
  });

  it("админу рассылка недоступна", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "a", role: "ADMIN" } } as never);
    vi.mocked(getUserAdminAccess).mockResolvedValue({ role: "ADMIN", sections: ["notifications"] });
    expect((await call()).status).toBe(403);
    expect(createBroadcast).not.toHaveBeenCalled();
  });
});
