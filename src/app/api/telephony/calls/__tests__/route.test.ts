import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/modules/telephony/service", () => ({ listCalls: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  hasRole: (user: { role: string }, required: string) => {
    const roles = ["USER", "MANAGER", "ADMIN", "SUPERADMIN"];
    return roles.indexOf(user.role) >= roles.indexOf(required);
  },
  getUserAdminAccess: vi.fn(),
  STRICT_ACCESS_MODULES: new Set(["nedelovoy"]),
}));
import { auth } from "@/lib/auth";
import { getUserAdminAccess } from "@/lib/permissions";
import { listCalls } from "@/modules/telephony/service";
import { GET } from "../route";

const request = (query = "") => new NextRequest(`https://example.test/api/telephony/calls${query}`);
const setRole = (role: string) => vi.mocked(auth).mockResolvedValue({ user: { id: "user", role } } as never);

beforeEach(() => vi.resetAllMocks());

describe("GET /api/telephony/calls access regression", () => {
  it("never falls back to an unscoped journal on malformed query parameters", async () => {
    setRole("USER");
    expect((await GET(request("?page=bad"))).status).toBe(403);
    setRole("SUPERADMIN");
    vi.mocked(getUserAdminAccess).mockResolvedValue({ role: "SUPERADMIN", sections: ["telephony"] });
    expect((await GET(request("?page=bad"))).status).toBe(422);
    expect(listCalls).not.toHaveBeenCalled();
  });

  it("гейт как у страницы «Звонки»: раздел направления журнал не открывает", async () => {
    setRole("MANAGER");
    vi.mocked(getUserAdminAccess).mockResolvedValue({ role: "MANAGER", sections: ["gazebos"] });
    expect((await GET(request())).status).toBe(403);
    expect((await GET(request("?moduleSlug=gazebos"))).status).toBe(403);
    expect(listCalls).not.toHaveBeenCalled();
  });

  it("allows the owner's valid unscoped request and denies guests", async () => {
    expect((await GET(request())).status).toBe(401);
    setRole("SUPERADMIN");
    vi.mocked(getUserAdminAccess).mockResolvedValue({ role: "SUPERADMIN", sections: ["telephony"] });
    vi.mocked(listCalls).mockResolvedValue({ calls: [], total: 0, page: 1, perPage: 20 });
    expect((await GET(request())).status).toBe(200);
  });
});
