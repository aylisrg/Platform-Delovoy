import { beforeEach, describe, expect, it, vi } from "vitest";

// Страница отдаёт данные сразу в HTML: проверка раздела обязана идти до
// первого запроса. Мок отказывает так же, как redirect().
vi.mock("@/lib/require-admin-section-page", () => ({
  requireAdminSectionPage: vi.fn(async (section: string) => {
    throw new Error(`DENIED ${section}`);
  }),
}));

const { touched } = vi.hoisted(() => ({ touched: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: new Proxy({}, {
    get: (_target, model) => new Proxy({}, {
      get: (_m, method) => async () => touched(`${String(model)}.${String(method)}`),
    }),
  }),
}));
vi.mock("@/lib/auth", () => ({
  auth: async () => ({ user: { id: "staff-1", role: "SUPERADMIN", adminSections: [] } }),
}));
vi.mock("@/modules/inventory/service-v2", () => ({ getInventoryDashboard: () => touched("inventory.dashboard") }));
vi.mock("@/modules/monitoring/service", () => ({
  getRecentEvents: () => touched("monitoring.events"),
  getEventStats: () => touched("monitoring.stats"),
}));
vi.mock("@/modules/monitoring/architect-service", () => ({
  getSystemMap: () => touched("architect.systemMap"),
  getAggregateAnalytics: () => touched("architect.analytics"),
  getPaginatedAuditLogs: () => touched("architect.audit"),
}));
vi.mock("@/modules/notifications/health", () => ({ notificationsHealth: () => touched("notifications.health") }));

type Page = (props: never) => unknown;
const props = { params: Promise.resolve({ slug: "cafe" }), searchParams: Promise.resolve({}) } as never;

const pages: [string, string, () => Promise<{ default: unknown }>][] = [
  ["inventory", "inventory", () => import("../inventory/page")],
  ["inventory/suppliers", "inventory", () => import("../inventory/suppliers/page")],
  ["inventory/dashboard", "inventory", () => import("../inventory/dashboard/page")],
  ["architect", "architect", () => import("../architect/page")],
  ["architect/analytics", "architect", () => import("../architect/analytics/page")],
  ["architect/logs", "architect", () => import("../architect/logs/page")],
  ["architect/deletions", "architect", () => import("../architect/deletions/page")],
  ["architect/modules/[slug]", "architect", () => import("../architect/modules/[slug]/page")],
  ["monitoring", "monitoring", () => import("../monitoring/page")],
];

describe("склад, архитектор и мониторинг проверяют раздел до чтения данных", () => {
  beforeEach(() => touched.mockClear());

  it.each(pages)("/admin/%s → %s", async (_path, section, load) => {
    const Page = (await load()).default as Page;
    await expect((async () => Page(props))()).rejects.toThrow(`DENIED ${section}`);
    expect(touched).not.toHaveBeenCalled();
  }, 30_000);
});
