import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Role } from "@prisma/client";

const h = vi.hoisted(() => {
  const stub = () =>
    new Proxy({} as Record<string, ReturnType<typeof vi.fn>>, {
      get: (target, name: string) => (target[name] ??= vi.fn()),
      has: () => true,
    });
  return { v1: stub(), v2: stub(), stock: stub(), auth: vi.fn(), access: vi.fn(), rateLimit: vi.fn(), logAudit: vi.fn() };
});

class InventoryError extends Error {
  constructor(public code: string, message: string) {
    super(message);
  }
}
const V1 = [
  "listPublicSkus", "listAllSkus", "createSku", "updateSku", "archiveSku", "getSku", "receiveStock", "receiveStockByName",
  "adjustStock", "voidTransaction", "listTransactions", "getAnalytics", "searchSkus", "mergeSku", "getHealth",
  "listReceipts", "getTransaction", "getAvailableInventory", "findSkusByName",
];
const V2 = [
  "createStockReceipt", "confirmReceipt", "editDraftReceipt", "correctReceipt", "deleteStockReceipt", "flagProblem",
  "getReceipt", "getReceiptCorrections", "listReceipts", "listPendingReceipts", "notifyReceiptAwaitsConfirmation",
  "createAudit", "listAudits", "getAudit", "submitAuditCounts", "finalizeAudit", "createWriteOff", "createBatchWriteOff",
  "listWriteOffs", "autoWriteOffExpired", "listMovements", "getExpiringBatches", "getInventoryDashboard",
  "listSuppliers", "createSupplier", "updateSupplier", "getSupplier", "deactivateSupplier",
];
const pick = (from: Record<string, unknown>, names: string[]) =>
  Object.fromEntries(names.map((n) => [n, from[n]]));

vi.mock("@/lib/auth", () => ({ auth: h.auth }));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/lib/logger", () => ({ logAudit: h.logAudit, log: {} }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: h.rateLimit }));
vi.mock("@/lib/permissions", async (original) => ({
  ...(await original<typeof import("@/lib/permissions")>()),
  getUserAdminAccess: h.access,
}));
vi.mock("@/modules/inventory/service", () => ({ ...pick(h.v1, V1), InventoryError }));
vi.mock("@/modules/inventory/service-v2", () => ({ ...pick(h.v2, V2), InventoryError }));
vi.mock("@/modules/inventory/stock", () => pick(h.stock, ["updateReceipt", "deleteReceipt", "recalculateStock"]));

const ROOT = join(__dirname, "..");
const OPEN = ["route.ts", "health/route.ts"];
const routes = readdirSync(ROOT, { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith("route.ts"))
  .map((f) => relative("", f));

type Handler = (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>;
async function call(route: string, method: string, body?: unknown, query = "") {
  const mod = (await import(join(ROOT, route))) as Record<string, Handler>;
  const init = method === "GET" ? { method } : { method, body: JSON.stringify(body ?? {}) };
  return mod[method](new NextRequest(`http://x/api/inventory${query}`, init), { params: Promise.resolve({ id: "r1" }) });
}
function signIn(role: Role, sections: string[]) {
  h.auth.mockResolvedValue({ user: { id: "u1", role } });
  h.access.mockResolvedValue({ role, sections });
}

beforeEach(() => {
  vi.clearAllMocks();
  h.rateLimit.mockResolvedValue(null);
});

describe("доступ к API склада", () => {
  it.each(routes.filter((r) => !OPEN.includes(r)))("%s закрыт без раздела «Склад»", async (route) => {
    const mod = (await import(join(ROOT, route))) as Record<string, unknown>;
    const methods = ["GET", "POST", "PATCH", "DELETE"].filter((m) => m in mod);
    expect(methods.length).toBeGreaterThan(0);
    for (const method of methods) {
      // Менеджер другого раздела: роль подходит, раздела нет.
      signIn("MANAGER", ["cafe"]);
      expect((await call(route, method)).status, method).toBe(403);
      h.auth.mockResolvedValue(null);
      expect((await call(route, method)).status, method).toBe(401);
    }
    for (const service of [h.v1, h.v2, h.stock]) {
      for (const fn of Object.values(service)) expect(fn).not.toHaveBeenCalled();
    }
  });

  it("публичный список для формы брони открыт, но ограничен по частоте", async () => {
    h.auth.mockResolvedValue(null);
    h.v1.listPublicSkus.mockResolvedValue([]);
    expect((await call("route.ts", "GET")).status).toBe(200);
    h.rateLimit.mockResolvedValue(Response.json({}, { status: 429 }));
    expect((await call("route.ts", "GET")).status).toBe(429);
    expect(h.rateLimit).toHaveBeenCalledWith(expect.anything(), "public");
  });
});

describe("приходы", () => {
  const LIST = "receipts-v2/route.ts";
  const ONE = "receipts-v2/[id]/route.ts";
  const items = [{ skuId: "s1", quantity: 2 }];

  it("ADMIN с разделом видит все приходы и черновики, в том числе без модуля", async () => {
    signIn("ADMIN", ["inventory"]);
    h.v2.listReceipts.mockResolvedValue({ receipts: [], total: 0, page: 1, perPage: 50 });
    h.v2.listPendingReceipts.mockResolvedValue([]);
    expect((await call(LIST, "GET")).status).toBe(200);
    const filter = h.v2.listReceipts.mock.calls[0][0];
    expect([filter.moduleSlug, filter.moduleSlugs, filter.performedById]).toEqual([undefined, undefined, undefined]);
    expect((await call("receipts-v2/pending/route.ts", "GET")).status).toBe(200);
    expect(h.v2.listPendingReceipts).toHaveBeenCalledWith({ moduleSlug: undefined });
  });

  it("MANAGER видит только свои и не правит", async () => {
    signIn("MANAGER", ["inventory"]);
    h.v2.listReceipts.mockResolvedValue({ receipts: [], total: 0, page: 1, perPage: 50 });
    await call(LIST, "GET");
    expect(h.v2.listReceipts.mock.calls[0][0].performedById).toBe("u1");

    h.v2.getReceipt.mockResolvedValue({ id: "r1", performedById: "other", confirmedAt: null });
    h.v2.getReceiptCorrections.mockResolvedValue([]);
    const problem = { problemNote: "не хватает двух бутылок" };
    expect((await call(ONE, "GET")).status).toBe(403);
    expect((await call("receipts-v2/[id]/corrections/route.ts", "GET")).status).toBe(403);
    expect((await call("receipts-v2/[id]/problem/route.ts", "POST", problem)).status).toBe(403);
    h.v2.getReceipt.mockResolvedValue({ id: "r1", performedById: "u1", confirmedAt: null });
    expect((await call(ONE, "PATCH", { items })).status).toBe(403);
    expect(h.v2.editDraftReceipt).not.toHaveBeenCalled();
  });

  it("оставшийся черновиком приход сообщает администраторам, подтверждённый — нет", async () => {
    const body = { receivedAt: "2026-12-01", items };
    h.v2.createStockReceipt.mockResolvedValue({ receiptId: "r1", status: "DRAFT" });
    signIn("MANAGER", ["inventory"]);
    expect((await call(LIST, "POST", body)).status).toBe(201);
    expect(h.v2.notifyReceiptAwaitsConfirmation).toHaveBeenCalledWith("r1");

    h.v2.notifyReceiptAwaitsConfirmation.mockClear();
    h.v2.confirmReceipt.mockResolvedValue({ status: "CONFIRMED", batchIds: [] });
    signIn("ADMIN", ["inventory"]);
    expect((await call(LIST, "POST", body)).status).toBe(201);
    expect(h.v2.notifyReceiptAwaitsConfirmation).not.toHaveBeenCalled();
  });

  it("оприходованный приход правится только коррекцией — вместе с шапкой", async () => {
    signIn("ADMIN", ["inventory"]);
    h.v2.getReceipt.mockResolvedValue({ id: "r1", status: "PROBLEM", confirmedAt: new Date(), performedById: "x" });
    h.v2.correctReceipt.mockResolvedValue({ correctionId: "c1" });
    const header = { supplierId: null, invoiceNumber: "7", receivedAt: "2026-12-01", notes: null };
    expect((await call(ONE, "PATCH", { ...header, items, correctionReason: "недовоз" })).status).toBe(200);
    expect(h.v2.correctReceipt).toHaveBeenCalledWith("r1", { ...header, items, correctionReason: "недовоз" }, "u1");
    expect(h.v2.editDraftReceipt).not.toHaveBeenCalled();
    expect(h.v2.confirmReceipt).not.toHaveBeenCalled();
  });
});
