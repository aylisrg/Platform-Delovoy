import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { Role } from "@prisma/client";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/db", () => ({ prisma: {
  user: { findUnique: vi.fn() }, adminPermission: { findMany: vi.fn() },
} }));
vi.mock("@/modules/cafe/service", () => ({ getMenuItem: vi.fn(), updateMenuItem: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logAudit: vi.fn() }));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { getMenuItem, updateMenuItem } from "@/modules/cafe/service";
import { GET, PATCH } from "../route";

const item = (overrides = {}) => ({
  id: "item-1", name: "Латте", price: 250, isAvailable: true, deletedAt: null, ...overrides,
});
const params = { params: Promise.resolve({ id: "item-1" }) };
const read = () => GET(new NextRequest("http://localhost/api/cafe/menu/item-1"), params);
const patch = () =>
  PATCH(
    new NextRequest("http://localhost/api/cafe/menu/item-1", {
      method: "PATCH",
      body: JSON.stringify({ price: 1 }),
      headers: { "Content-Type": "application/json" },
    }),
    params
  );

function signIn(role: Role | null, sections: string[] = []) {
  vi.mocked(auth).mockResolvedValue((role ? { user: { id: "staff", role } } : null) as never);
  vi.mocked(prisma.user.findUnique).mockResolvedValue((role ? { role } : null) as never);
  vi.mocked(prisma.adminPermission.findMany).mockResolvedValue(
    sections.map((section) => ({ section })) as never
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getMenuItem).mockResolvedValue(item() as never);
  vi.mocked(updateMenuItem).mockResolvedValue(item({ price: 1 }) as never);
});

describe("PATCH /api/cafe/menu/:id", () => {
  it.each([
    ["аноним", null, [], 401],
    ["гость", "USER", [], 403],
    ["менеджер только Плей Парка", "MANAGER", ["ps-park"], 403],
    ["менеджер кафе", "MANAGER", ["cafe"], 200],
    ["суперадмин", "SUPERADMIN", [], 200],
  ] as const)("%s → %s", async (_name, role, sections, status) => {
    signIn(role, [...sections]);
    expect((await patch()).status).toBe(status);
    expect(updateMenuItem).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
  });
});

describe("GET /api/cafe/menu/:id", () => {
  it("позиция в продаже видна любому", async () => {
    signIn(null);
    expect((await read()).status).toBe(200);
  });

  it.each([
    ["скрытая", { isAvailable: false }],
    ["удалённая", { deletedAt: new Date() }],
  ])("%s позиция: персоналу кафе — да, остальным её нет", async (_name, state) => {
    vi.mocked(getMenuItem).mockResolvedValue(item(state) as never);

    for (const [role, sections] of [[null, []], ["USER", []], ["MANAGER", ["ps-park"]]] as const) {
      signIn(role, [...sections]);
      expect((await read()).status, String(role)).toBe(404);
    }
    signIn("MANAGER", ["cafe"]);
    expect((await read()).status).toBe(200);
  });
});
