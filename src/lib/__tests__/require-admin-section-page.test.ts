import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@prisma/client";

vi.mock("@/lib/db", () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    adminPermission: { findMany: vi.fn() },
  },
}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
// Настоящий redirect() прерывает рендер исключением — мок обязан делать то же.
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT ${url}`);
  }),
}));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { requireAdminSectionPage } from "../require-admin-section-page";

function stored(role: Role | null, sections: string[] = []) {
  vi.mocked(prisma.user.findUnique).mockResolvedValue(role ? ({ role } as never) : null);
  vi.mocked(prisma.adminPermission.findMany).mockResolvedValue(
    sections.map((section) => ({ section })) as never,
  );
}

function signedIn(role: Role, adminSections: string[] = []) {
  vi.mocked(auth).mockResolvedValue({ user: { id: "staff-1", role, adminSections } } as never);
}

describe("requireAdminSectionPage", () => {
  beforeEach(() => vi.clearAllMocks());

  it("гостя уводит на вход и не ходит за грантами", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    await expect(requireAdminSectionPage("gazebos")).rejects.toThrow("REDIRECT /auth/signin");
    expect(prisma.adminPermission.findMany).not.toHaveBeenCalled();
  });

  it("менеджер с грантом получает сессию", async () => {
    signedIn("MANAGER", ["gazebos"]);
    stored("MANAGER", ["gazebos"]);
    const session = await requireAdminSectionPage("gazebos");
    expect(session.user.id).toBe("staff-1");
  });

  it("снятый раздел закрыт сразу, даже если он ещё в JWT", async () => {
    signedIn("MANAGER", ["gazebos"]);
    stored("MANAGER", ["ps-park"]);
    await expect(requireAdminSectionPage("gazebos")).rejects.toThrow("REDIRECT /admin/forbidden");
  });

  it("пониженная роль закрыта сразу, даже если в JWT ещё SUPERADMIN", async () => {
    signedIn("SUPERADMIN");
    stored("USER");
    await expect(requireAdminSectionPage("modules")).rejects.toThrow("REDIRECT /admin/forbidden");
  });

  it("ADMIN владеет беседками и Плей Парком по роли, без записи в AdminPermission", async () => {
    signedIn("ADMIN");
    stored("ADMIN");
    await expect(requireAdminSectionPage("gazebos")).resolves.toBeTruthy();
    await expect(requireAdminSectionPage("ps-park")).resolves.toBeTruthy();
    await expect(requireAdminSectionPage("modules")).rejects.toThrow("REDIRECT /admin/forbidden");
  });

  it("строгий раздел требует явного гранта и от суперадмина", async () => {
    signedIn("SUPERADMIN");
    stored("SUPERADMIN");
    await expect(requireAdminSectionPage("nedelovoy")).rejects.toThrow("REDIRECT /admin/forbidden");
    stored("SUPERADMIN", ["nedelovoy"]);
    await expect(requireAdminSectionPage("nedelovoy")).resolves.toBeTruthy();
  });
});
