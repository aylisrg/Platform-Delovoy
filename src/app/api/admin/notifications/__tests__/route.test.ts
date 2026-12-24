import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: { notificationLog: { findMany: vi.fn().mockResolvedValue([]) } } }));
vi.mock("@/lib/permissions", () => ({ getUserAdminSections: vi.fn().mockResolvedValue(["gazebos"]) }));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { GET } from "../route";

const signIn = (role?: string) => vi.mocked(auth).mockResolvedValue((role ? { user: { id: "u1", role } } : null) as never);

beforeEach(() => vi.clearAllMocks());

describe("GET /api/admin/notifications", () => {
  it("показывает события своих разделов без служебных отметок планировщика", async () => {
    signIn("MANAGER");
    expect((await GET()).status).toBe(200);
    expect(vi.mocked(prisma.notificationLog.findMany).mock.calls[0][0]!.where).toEqual({
      userId: null,
      recipient: { not: "scheduler" },
      moduleSlug: { in: ["gazebos"] },
    });
  });

  it.each([[undefined], ["USER"]])("роль %s — отказ", async (role) => {
    signIn(role);
    expect((await GET()).status).toBe(401);
    expect(prisma.notificationLog.findMany).not.toHaveBeenCalled();
  });
});
