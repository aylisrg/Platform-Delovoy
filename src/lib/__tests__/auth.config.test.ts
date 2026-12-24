// #527: isPublicApiRoute раньше матчила по префиксу (startsWith("/api/gazebos")
// и т.п.) — это открывало анонимный GET-доступ ко ВСЕМ роутам под этими
// префиксами, включая админские с PII (booking history, timeline,
// active-sessions, /api/rental/[id] с полной карточкой арендатора). Эти
// тесты фиксируют точный allowlist: публичные роуты остаются публичными,
// PII-роуты требуют сессию.
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import {
  authConfig,
  GAZEBOS_RESERVED_SEGMENTS,
  PS_PARK_RESERVED_SEGMENTS,
} from "../auth.config";

function req(pathname: string, method: string = "GET") {
  return new NextRequest(`http://localhost${pathname}`, { method });
}

async function authorized(pathname: string, method: string = "GET") {
  return authConfig.callbacks!.authorized!({
    auth: null,
    request: req(pathname, method),
  } as never);
}

describe("authConfig.authorized — публичные роуты (#527)", () => {
  const publicGetRoutes = [
    "/api/cafe",
    "/api/cafe/health",
    "/api/cafe/menu/images/photo.jpg",
    "/api/gazebos",
    "/api/gazebos/availability",
    "/api/gazebos/health",
    "/api/gazebos/cljabc123resourceid", // GET /api/gazebos/[id] — карточка беседки
    "/api/ps-park",
    "/api/ps-park/availability",
    "/api/ps-park/health",
    "/api/ps-park/cljabc123tableid", // GET /api/ps-park/[id] — карточка стола
    "/api/parking",
    "/api/parking/health",
    "/api/rental/health",
    "/api/inventory",
    "/api/inventory/health",
  ];

  for (const path of publicGetRoutes) {
    it(`GET ${path} доступен анонимно`, async () => {
      expect(await authorized(path)).toBe(true);
    });
  }
});

describe("authConfig.authorized — PII-роуты требуют сессию (#527)", () => {
  const protectedGetRoutes = [
    // Раньше были public по startsWith("/api/gazebos") — отдают
    // clientName/clientPhone/cashAmount/cardAmount анонимно.
    "/api/gazebos/bookings",
    "/api/gazebos/bookings/booking-1",
    "/api/gazebos/timeline",
    // Раньше были public по startsWith("/api/ps-park").
    "/api/ps-park/bookings",
    "/api/ps-park/bookings/booking-1",
    "/api/ps-park/timeline",
    "/api/ps-park/active-sessions",
    // Раньше были public по startsWith("/api/rental") — /api/rental/[id]
    // отдавал полную карточку арендатора (телефон, email, ИНН) анонимно.
    "/api/rental",
    "/api/rental/office-1",
    "/api/rental/contracts",
    "/api/rental/tenants",
  ];

  for (const path of protectedGetRoutes) {
    it(`GET ${path} без сессии → не anonymous-true (401 либо редирект)`, async () => {
      const result = await authorized(path);
      expect(result).not.toBe(true);
    });
  }
});

describe("authConfig.authorized — /admin/* deny-пути возвращают Response, не boolean (#591)", () => {
  // next-auth@5.0.0-beta.31's handleAuth() ignores a bare `false` from this
  // callback whenever a custom middleware function is passed to auth() —
  // which src/proxy.ts always does. Only `authorized instanceof Response` is
  // enforced in that case. A regression back to `return false` here would
  // silently let every unauthenticated/unauthorized request through to
  // /admin/* pages without failing a single test that only checks truthiness.
  async function authorizedWithAuth(pathname: string, auth: unknown) {
    return authConfig.callbacks!.authorized!({
      auth,
      request: req(pathname),
    } as never);
  }

  it("GET /admin/dashboard без сессии — Response, не false", async () => {
    const result = await authorizedWithAuth("/admin/dashboard", null);
    expect(result).toBeInstanceOf(Response);
    expect(result).not.toBe(false);
  });

  it("GET /admin/dashboard без сессии — редирект на /auth/signin", async () => {
    const result = (await authorizedWithAuth(
      "/admin/dashboard",
      null
    )) as Response;
    const location = result.headers.get("Location");
    expect(location).toContain("/auth/signin");
    expect(location).toContain("callbackUrl=");
  });

  it("GET /admin/dashboard с ролью USER — Response, не false", async () => {
    const result = await authorizedWithAuth("/admin/dashboard", {
      user: { role: "USER", adminSections: [] },
    });
    expect(result).toBeInstanceOf(Response);
    expect(result).not.toBe(false);
  });

  it("GET /admin/dashboard с ролью USER — редирект на /admin/forbidden", async () => {
    const result = (await authorizedWithAuth("/admin/dashboard", {
      user: { role: "USER", adminSections: [] },
    })) as Response;
    const location = result.headers.get("Location");
    expect(location).toContain("/admin/forbidden");
  });

  it("GET /admin/dashboard с ролью SUPERADMIN — по-прежнему true", async () => {
    const result = await authorizedWithAuth("/admin/dashboard", {
      user: { role: "SUPERADMIN", adminSections: [] },
    });
    expect(result).toBe(true);
  });
});

describe("authConfig.authorized — удалённый bypass owner-decisions", () => {
  it("анонимный запрос к /api/admin/owner-decisions больше не проходит без сессии", async () => {
    expect(await authorized("/api/admin/owner-decisions")).not.toBe(true);
    expect(await authorized("/api/admin/owner-decisions", "POST")).not.toBe(true);
  });
});

describe("authConfig.authorized — сохранённые исключения не задеты (#527)", () => {
  it("POST /api/gazebos/book (гостевое бронирование) остаётся публичным", async () => {
    expect(await authorized("/api/gazebos/book", "POST")).toBe(true);
  });

  it("POST /api/cafe/checkout (QR-чекаут) остаётся публичным", async () => {
    expect(await authorized("/api/cafe/checkout", "POST")).toBe(true);
  });

  it("GET /api/payments/pay-1 (поллинг статуса оплаты) остаётся публичным", async () => {
    expect(await authorized("/api/payments/pay-1")).toBe(true);
  });

  it("GET /api/tasks/track/public-id остаётся публичным", async () => {
    expect(await authorized("/api/tasks/track/public-id")).toBe(true);
  });

  it("POST /api/analytics/events (funnel beacon) остаётся публичным", async () => {
    expect(await authorized("/api/analytics/events", "POST")).toBe(true);
  });

  it("GET /api/analytics/events требует сессию (только POST в allowlist)", async () => {
    expect(await authorized("/api/analytics/events")).not.toBe(true);
  });
});

describe("authConfig.authorized — серверные вызовы без сессии, у которых своя проверка", () => {
  const allowed: Array<[string, string]> = [
    ["GET", "/api/bot/my-bookings"],
    ["POST", "/api/internal/auth/bot-login-token"],
    ["POST", "/api/monitoring/client-error"],
    ["POST", "/api/avito/webhook/messenger"],
    ["POST", "/api/avito/webhook/calls"],
  ];

  for (const [method, pathname] of allowed) {
    it(`${method} ${pathname} доходит до роута`, async () => {
      expect(await authorized(pathname, method)).toBe(true);
    });

    it(`${pathname} открыт ровно на ${method} и ровно этим путём`, async () => {
      const otherMethod = method === "GET" ? "PATCH" : "GET";
      expect(await authorized(pathname, otherMethod)).not.toBe(true);
      expect(await authorized(`${pathname}-x`, "GET")).not.toBe(true);
      expect(await authorized(`${pathname}/x`, "GET")).not.toBe(true);
    });
  }

  it("соседние роуты под теми же префиксами остаются за сессией", async () => {
    for (const [method, pathname] of [
      ["GET", "/api/bot/book"],
      ["POST", "/api/internal/auth/other"],
      ["GET", "/api/monitoring/events"],
      ["POST", "/api/avito/webhook/setup"],
      ["GET", "/api/avito/items"],
    ]) {
      expect(await authorized(pathname, method), `${method} ${pathname}`).not.toBe(true);
    }
  });
});

// Новый литеральный каталог под /api/gazebos или /api/ps-park, забытый в
// наборе, молча становится анонимным: proxy принимает его имя за id ресурса.
describe("RESERVED_SEGMENTS совпадают с каталогами роутов", () => {
  const cases: Array<[string, ReadonlySet<string>]> = [
    ["gazebos", GAZEBOS_RESERVED_SEGMENTS],
    ["ps-park", PS_PARK_RESERVED_SEGMENTS],
  ];

  function hasRoute(dir: string): boolean {
    if (existsSync(path.join(dir, "route.ts"))) return true;
    return readdirSync(dir, { withFileTypes: true }).some(
      (entry) => entry.isDirectory() && hasRoute(path.join(dir, entry.name)),
    );
  }

  for (const [slug, reserved] of cases) {
    it(`/api/${slug}`, () => {
      const root = path.join(process.cwd(), "src/app/api", slug);
      const literal = readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith("[") && !e.name.startsWith("__"))
        .filter((e) => hasRoute(path.join(root, e.name)))
        .map((e) => e.name)
        .sort();
      expect([...reserved].sort()).toEqual(literal);
    });

    it(`GET /api/${slug}/{print-schedule,week-timeline,guests} анонимно закрыт`, async () => {
      for (const segment of ["print-schedule", "week-timeline", "guests"]) {
        expect(await authorized(`/api/${slug}/${segment}`)).not.toBe(true);
      }
    });
  }
});

describe("authConfig.authorized — карточка гостя", () => {
  const open = (pathname: string, role: string, adminSections: string[]) =>
    authConfig.callbacks!.authorized!({
      auth: { user: { role, adminSections } },
      request: req(pathname),
    } as never);

  it.each(["MANAGER", "ADMIN"])("%s с ps-park или gazebos открывает карточку, но не список", async (role) => {
    for (const section of ["ps-park", "gazebos"]) {
      expect(await open("/admin/clients/guest-1", role, [section])).toBe(true);
      expect(await open("/admin/clients", role, [section])).not.toBe(true);
      expect(await open("/admin/clients/", role, [section])).not.toBe(true);
      expect(await open("/admin/clients/guest-1/x", role, [section])).not.toBe(true);
    }
  });

  it("раздел clients открывает и карточку, и список", async () => {
    expect(await open("/admin/clients/guest-1", "MANAGER", ["clients"])).toBe(true);
    expect(await open("/admin/clients", "MANAGER", ["clients"])).toBe(true);
  });

  it("сотрудник только с cafe и обычный пользователь карточку не открывают", async () => {
    expect(await open("/admin/clients/guest-1", "MANAGER", ["cafe"])).not.toBe(true);
    expect(await open("/admin/clients/guest-1", "USER", ["ps-park"])).not.toBe(true);
  });
});
