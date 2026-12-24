import { beforeEach, describe, expect, it, vi } from "vitest";

// Страница читает БД сама и отдаёт результат в HTML, поэтому проверка раздела
// обязана идти до первого запроса. Мок отказывает так же, как redirect().
vi.mock("@/lib/require-admin-section-page", () => ({
  requireAdminSectionPage: vi.fn(async (section: string) => {
    throw new Error(`DENIED ${section}`);
  }),
}));

const { touched } = vi.hoisted(() => ({ touched: vi.fn() }));
vi.mock("@/lib/db", () => ({
  prisma: new Proxy({}, {
    get: (_target, model) => new Proxy({}, {
      get: (_m, method) => (...args: unknown[]) => {
        touched(`${String(model)}.${String(method)}`, ...args);
        return Promise.resolve(null);
      },
    }),
  }),
}));
vi.mock("@/lib/auth", () => ({
  auth: async () => ({ user: { id: "staff-1", role: "SUPERADMIN", adminSections: [] } }),
}));
vi.mock("@/modules/gazebos/service", () => ({
  getTimeline: () => touched("gazebos.getTimeline"),
  listResources: () => touched("gazebos.listResources"),
  getBooking: () => touched("gazebos.getBooking"),
}));
vi.mock("@/modules/gazebos/marketing-service", () => ({
  getGazebosMarketingStats: () => touched("gazebos.marketing"),
}));
vi.mock("@/modules/ps-park/service", () => ({
  getTimeline: () => touched("ps-park.getTimeline"),
  getActiveSessions: () => touched("ps-park.getActiveSessions"),
  listTables: () => touched("ps-park.listTables"),
  getSessionDetail: () => touched("ps-park.getSessionDetail"),
}));
vi.mock("@/modules/subscriptions/service", () => ({
  getSubscription: () => touched("subscriptions.getSubscription"),
}));
vi.mock("@/modules/clients/service", () => ({
  listClients: () => touched("clients.listClients"),
}));
vi.mock("@/modules/payments/service", () => ({
  getBookingPaymentSummaries: () => touched("payments.summaries"),
  getBookingPaymentDetail: () => touched("payments.detail"),
}));

type Page = (props: never) => unknown;
const props = {
  params: Promise.resolve({ id: "id-1" }),
  searchParams: Promise.resolve({}),
} as never;

const pages: [string, string, () => Promise<{ default: unknown }>][] = [
  ["gazebos", "gazebos", () => import("../gazebos/page")],
  ["gazebos/resources", "gazebos", () => import("../gazebos/resources/page")],
  ["gazebos/marketing", "gazebos", () => import("../gazebos/marketing/page")],
  ["gazebos/clients", "gazebos", () => import("../gazebos/clients/page")],
  ["gazebos/bookings/[id]", "gazebos", () => import("../gazebos/bookings/[id]/page")],
  ["ps-park", "ps-park", () => import("../ps-park/page")],
  ["ps-park/resources", "ps-park", () => import("../ps-park/resources/page")],
  ["ps-park/settings", "ps-park", () => import("../ps-park/settings/page")],
  ["ps-park/clients", "ps-park", () => import("../ps-park/clients/page")],
  ["ps-park/sessions/[id]", "ps-park", () => import("../ps-park/sessions/[id]/page")],
  ["ps-park/subscriptions", "ps-park", () => import("../ps-park/subscriptions/page")],
  ["ps-park/subscriptions/[id]", "ps-park", () => import("../ps-park/subscriptions/[id]/page")],
  ["modules", "modules", () => import("../modules/page")],
];

describe("серверные страницы разделов проверяют доступ до чтения данных", () => {
  beforeEach(() => touched.mockClear());

  it.each(pages)("/admin/%s → %s", async (_path, section, load) => {
    const Page = (await load()).default as Page;
    await expect((async () => Page(props))()).rejects.toThrow(`DENIED ${section}`);
    expect(touched).not.toHaveBeenCalled();
  }, 30_000);
});
