import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { notificationLog: { findMany: vi.fn(), count: vi.fn() } } }));
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { GET } from "../route";

const call = (query = "") => GET(new NextRequest(`https://example.test/api/notifications/history${query}`));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.notificationLog.findMany).mockResolvedValue([]);
  vi.mocked(prisma.notificationLog.count).mockResolvedValue(0);
});

describe("GET /api/notifications/history", () => {
  it("чужой журнал отправок не открывается ни менеджеру, ни админу", async () => {
    expect((await call()).status).toBe(401);
    for (const role of ["USER", "MANAGER", "ADMIN"]) {
      vi.mocked(auth).mockResolvedValue({ user: { id: "u", role } } as never);
      expect((await call("?userId=other")).status).toBe(403);
    }
    expect(prisma.notificationLog.findMany).not.toHaveBeenCalled();
  });

  it("суперадмин видит журнал выбранного человека без текста и адреса", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "owner", role: "SUPERADMIN" } } as never);
    expect((await call("?userId=other")).status).toBe(200);
    const args = vi.mocked(prisma.notificationLog.findMany).mock.calls[0][0]!;
    expect(args.where).toEqual({ userId: "other" });
    expect(Object.keys(args.select!)).not.toEqual(expect.arrayContaining(["message"]));
    expect(Object.keys(args.select!)).not.toEqual(expect.arrayContaining(["recipient"]));
  });
});
