import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/modules/telephony/service", () => ({ getCallLog: vi.fn(), getRecordingUrl: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  getUserAdminAccess: vi.fn(),
  STRICT_ACCESS_MODULES: new Set(["nedelovoy"]),
}));
import { auth } from "@/lib/auth";
import { getUserAdminAccess } from "@/lib/permissions";
import { getCallLog, getRecordingUrl } from "@/modules/telephony/service";
import { GET } from "../route";

const call = () =>
  GET(new NextRequest("https://example.test/api/telephony/calls/c1/recording"), { params: Promise.resolve({ id: "c1" }) });
const as = (role: "MANAGER" | "ADMIN" | "SUPERADMIN", sections: string[]) => {
  vi.mocked(auth).mockResolvedValue({ user: { id: "u", role } } as never);
  vi.mocked(getUserAdminAccess).mockResolvedValue({ role, sections });
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getCallLog).mockResolvedValue({ id: "c1", status: "COMPLETED" } as never);
  vi.mocked(getRecordingUrl).mockResolvedValue("https://rec.example/1.mp3");
});

describe("GET /api/telephony/calls/:id/recording", () => {
  it("запись разговора не отдаётся сотруднику без раздела «Звонки»", async () => {
    expect((await call()).status).toBe(401);
    as("MANAGER", ["gazebos"]);
    expect((await call()).status).toBe(403);
    as("ADMIN", ["gazebos", "rental"]);
    expect((await call()).status).toBe(403);
    expect(getRecordingUrl).not.toHaveBeenCalled();
  });

  it("владелец получает ссылку", async () => {
    as("SUPERADMIN", ["telephony"]);
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).data.recordingUrl).toBe("https://rec.example/1.mp3");
  });
});
