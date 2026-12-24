import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    booking: { count: vi.fn() },
    order: { count: vi.fn() },
    rentalInquiry: { count: vi.fn() },
    feedbackItem: { count: vi.fn() },
    user: { count: vi.fn() },
  },
}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/permissions", () => ({ getUserAdminSections: vi.fn() }));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getUserAdminSections } from "@/lib/permissions";
import { GET } from "../route";

function signedIn(sections: string[]) {
  vi.mocked(auth).mockResolvedValue({ user: { id: "staff-1", role: "MANAGER" } } as never);
  vi.mocked(getUserAdminSections).mockResolvedValue(sections);
}

describe("GET /api/admin/badge-counts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("401 без сессии", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    expect((await GET()).status).toBe(401);
    expect(prisma.booking.count).not.toHaveBeenCalled();
  });

  it("не считает удалённые записи и брони, ждущие онлайн-оплату", async () => {
    signedIn(["gazebos", "ps-park", "cafe"]);
    vi.mocked(prisma.booking.count).mockResolvedValue(2);
    vi.mocked(prisma.order.count).mockResolvedValue(3);

    const body = await (await GET()).json();

    expect(body.data).toEqual({ gazebos: 2, "ps-park": 2, cafe: 3 });
    expect(prisma.booking.count).toHaveBeenCalledWith({
      where: { moduleSlug: "gazebos", status: "PENDING", deletedAt: null },
    });
    expect(prisma.booking.count).toHaveBeenCalledWith({
      where: { moduleSlug: "ps-park", status: "PENDING", acceptedOfferAt: null, deletedAt: null },
    });
    expect(prisma.order.count).toHaveBeenCalledWith({
      where: { moduleSlug: "cafe", status: "NEW", deletedAt: null },
    });
  });

  it("не опрашивает разделы, которых у сотрудника нет", async () => {
    signedIn(["cafe"]);
    vi.mocked(prisma.order.count).mockResolvedValue(0);
    await GET();
    expect(prisma.booking.count).not.toHaveBeenCalled();
    expect(prisma.feedbackItem.count).not.toHaveBeenCalled();
  });
});
