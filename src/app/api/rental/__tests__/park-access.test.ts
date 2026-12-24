/**
 * Доступ к CRM аренды решает раздел админки, а не роль: менеджер кафе раньше
 * открывал арендаторов и договоры Делового одной ролью MANAGER. Плюс граница
 * парков: чужой id в маршруте — 404.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

const mockAuth = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => mockAuth() }));

const mockAccess = vi.fn();
vi.mock("@/lib/permissions", () => ({
  getUserAdminAccess: (...args: unknown[]) => mockAccess(...args),
  STRICT_ACCESS_MODULES: new Set(["nedelovoy"]),
}));

vi.mock("@/lib/logger", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn().mockResolvedValue(null) }));
vi.mock("@/modules/notifications/queue", () => ({ enqueueNotification: vi.fn() }));
vi.mock("@/modules/tasks/service", () => ({ createTask: vi.fn() }));

// Любой запрос к БД отвечает «пусто»: до мутаций дело дойти не должно.
const touched = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/db", () => ({
  prisma: new Proxy(
    {},
    {
      get: (_t, model: string) =>
        new Proxy(
          {},
          {
            get: (_m, method: string) => async () => {
              touched.push(`${model}.${method}`);
              if (method === "findMany" || method === "groupBy") return [];
              if (method === "count") return 0;
              return null;
            },
          }
        ),
    }
  ),
}));

type Handler = (
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) => Promise<Response>;

const load = {
  "tenants": () => import("@/app/api/rental/tenants/route"),
  "tenants/[id]": () => import("@/app/api/rental/tenants/[id]/route"),
  "tenants/[id]/contracts": () => import("@/app/api/rental/tenants/[id]/contracts/route"),
  "contracts": () => import("@/app/api/rental/contracts/route"),
  "contracts/[id]": () => import("@/app/api/rental/contracts/[id]/route"),
  "contracts/[id]/renew": () => import("@/app/api/rental/contracts/[id]/renew/route"),
  "offices": () => import("@/app/api/rental/offices/route"),
  "offices/[id]": () => import("@/app/api/rental/offices/[id]/route"),
  "expiring": () => import("@/app/api/rental/expiring/route"),
  "reports": () => import("@/app/api/rental/reports/route"),
  "reports/revenue": () => import("@/app/api/rental/reports/revenue/route"),
  "reports/expiring": () => import("@/app/api/rental/reports/expiring/route"),
  "reports/occupancy": () => import("@/app/api/rental/reports/occupancy/route"),
};

function req(method = "GET", body?: unknown) {
  return new NextRequest("http://localhost/api/x", {
    method,
    ...(body !== undefined && {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
}
const ctx = { params: Promise.resolve({ id: "чужой" }) };

function loginAs(role: string, sections: string[]) {
  mockAuth.mockResolvedValue({ user: { id: "u1", role } });
  mockAccess.mockResolvedValue({ role, sections });
}

beforeEach(() => {
  vi.clearAllMocks();
  touched.length = 0;
});

describe("менеджер без раздела «Аренда»", () => {
  it.each(Object.keys(load) as (keyof typeof load)[])("GET /api/rental/%s → 403", async (path) => {
    loginAs("MANAGER", ["cafe"]);
    const mod = (await load[path]()) as unknown as { GET?: Handler; POST?: Handler };
    const handler = mod.GET ?? mod.POST!;
    const res = await handler(req(mod.GET ? "GET" : "POST", mod.GET ? undefined : {}), ctx);
    expect(res.status).toBe(403);
    expect(touched).toEqual([]);
  });

  it("с разделом доступ есть", async () => {
    loginAs("MANAGER", ["rental"]);
    const { GET } = await load["tenants"]();
    expect((await GET(req())).status).toBe(200);
  });
});

describe("маршруты НеДеловой", () => {
  const routes: [string, () => Promise<unknown>, "PATCH" | "POST", unknown][] = [
    ["payments/[id]", () => import("@/app/api/nedelovoy/payments/[id]/route"), "PATCH", { paidAt: null }],
    ["inquiries/[id]", () => import("@/app/api/nedelovoy/inquiries/[id]/route"), "PATCH", { isRead: true }],
    ["tasks/[id]", () => import("@/app/api/nedelovoy/tasks/[id]/route"), "PATCH", { status: "RESOLVED" }],
    ["contracts/[id]/renew", () => import("@/app/api/nedelovoy/contracts/[id]/renew/route"), "POST", { newEndDate: "2030-01-01" }],
    ["contracts/[id]/terminate", () => import("@/app/api/nedelovoy/contracts/[id]/terminate/route"), "POST", {}],
  ];

  it.each(routes)("%s: без гранта — 403 даже суперадмину", async (_p, get, method, body) => {
    loginAs("SUPERADMIN", ["rental"]);
    const mod = (await get()) as Record<string, Handler>;
    expect((await mod[method](req(method, body), ctx)).status).toBe(403);
    expect(touched).toEqual([]);
  });

  it.each(routes)("%s: чужая или отсутствующая запись — 404", async (_p, get, method, body) => {
    loginAs("SUPERADMIN", ["nedelovoy"]);
    const mod = (await get()) as Record<string, Handler>;
    expect((await mod[method](req(method, body), ctx)).status).toBe(404);
    expect(touched.filter((t) => /update|delete|create/.test(t))).toEqual([]);
  });

  it("расторгает договор только суперадмин", async () => {
    loginAs("MANAGER", ["nedelovoy"]);
    const { POST } = await import("@/app/api/nedelovoy/contracts/[id]/terminate/route");
    expect((await POST(req("POST", {}), ctx)).status).toBe(403);
    expect(touched).toEqual([]);
  });
});
