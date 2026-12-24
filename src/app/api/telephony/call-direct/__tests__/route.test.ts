import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ takeAttempt: vi.fn() }));
vi.mock("@/modules/telephony/service", () => ({
  initiateDirectCall: vi.fn(),
  TelephonyError: class TelephonyError extends Error {},
}));
vi.mock("@/lib/permissions", () => ({
  getUserAdminAccess: vi.fn(),
  STRICT_ACCESS_MODULES: new Set(["nedelovoy"]),
}));
import { auth } from "@/lib/auth";
import { getUserAdminAccess } from "@/lib/permissions";
import { takeAttempt } from "@/lib/rate-limit";
import { initiateDirectCall } from "@/modules/telephony/service";
import { POST } from "../route";

const call = () =>
  POST(new NextRequest("https://example.test/api/telephony/call-direct", {
    method: "POST",
    body: JSON.stringify({ phone: "79001234567", tenantId: "t1" }),
  }));
const as = (role: "USER" | "MANAGER" | "SUPERADMIN", sections: string[]) => {
  vi.mocked(auth).mockResolvedValue({ user: { id: "u", role } } as never);
  vi.mocked(getUserAdminAccess).mockResolvedValue({ role, sections });
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(takeAttempt).mockResolvedValue({ allowed: true });
  vi.mocked(initiateDirectCall).mockResolvedValue({ id: "c1", status: "RINGING", externalCallId: null, clientPhone: "79001234567" } as never);
});

describe("POST /api/telephony/call-direct", () => {
  it("без раздела аренды позвонить на произвольный номер нельзя", async () => {
    expect((await call()).status).toBe(401);
    as("USER", []);
    expect((await call()).status).toBe(403);
    as("MANAGER", ["cafe"]);
    expect((await call()).status).toBe(403);
    expect(initiateDirectCall).not.toHaveBeenCalled();
  });

  it.each([["rental"], ["nedelovoy"]])("раздел %s — звонок уходит", async (section) => {
    as("MANAGER", [section]);
    expect((await call()).status).toBe(200);
    expect(initiateDirectCall).toHaveBeenCalledWith("u", "79001234567", { tenantId: "t1", context: undefined });
  });

  it("слишком частые звонки останавливает до обращения к Novofon", async () => {
    as("MANAGER", ["rental"]);
    vi.mocked(takeAttempt).mockResolvedValue({ allowed: false, retryAfterSeconds: 30 });
    expect((await call()).status).toBe(429);
    expect(initiateDirectCall).not.toHaveBeenCalled();
  });
});
