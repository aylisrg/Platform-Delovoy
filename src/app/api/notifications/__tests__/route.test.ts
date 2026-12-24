import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { booking: { findMany: vi.fn() } } }));
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { GET } from "../route";

const call = () => GET(new NextRequest("https://example.test/api/notifications"));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.booking.findMany).mockResolvedValue([]);
});

describe("GET /api/notifications", () => {
  it("брони всех направлений видит только суперадмин", async () => {
    expect((await call()).status).toBe(401);
    for (const role of ["USER", "MANAGER", "ADMIN"]) {
      vi.mocked(auth).mockResolvedValue({ user: { id: "u", role } } as never);
      expect((await call()).status).toBe(403);
    }
    expect(prisma.booking.findMany).not.toHaveBeenCalled();
  });

  it("не запрашивает хеш токена управления и следы акцепта", async () => {
    vi.mocked(auth).mockResolvedValue({ user: { id: "u", role: "SUPERADMIN" } } as never);
    expect((await call()).status).toBe(200);

    const args = vi.mocked(prisma.booking.findMany).mock.calls[0][0]!;
    expect(args).not.toHaveProperty("include");
    const fields = Object.keys(args.select!);
    expect(fields).toContain("startTime");
    for (const secret of ["manageTokenHash", "acceptedIp", "acceptedUserAgent", "offerContentHash", "metadata"]) {
      expect(fields).not.toContain(secret);
    }
  });
});
