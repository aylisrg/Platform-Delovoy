// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

vi.mock("@/components/admin/workday", () => ({ Workday: () => null }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "manager", role: "MANAGER" } }) }));
vi.mock("@/lib/permissions", () => ({ getUserAdminSections: async () => ["dashboard", "cafe"] }));
vi.mock("@/components/admin/header", () => ({ AdminHeader: () => null }));
vi.mock("@/components/admin/server-status-card", () => ({ ServerStatusCard: () => <div>SERVER</div> }));
vi.mock("@/components/admin/telephony/summary-card", () => ({ TelephonySummaryCard: () => null }));
vi.mock("@/components/admin/dashboard-grid", () => ({ DashboardGrid: ({ cards }: { cards: { id: string; node: ReactNode }[] }) => <>{cards.map((card) => <div key={card.id}>{card.node}</div>)}</> }));
vi.mock("@/modules/analytics/service", () => ({ getDashboardStats: vi.fn() }));
import { getDashboardStats } from "@/modules/analytics/service";
import DashboardPage from "../page";

afterEach(cleanup);
it("менеджер кафе видит только разрешённые ссылки и показатели", async () => {
  vi.mocked(getDashboardStats).mockResolvedValue({ activeModules: null, totalModules: null, bookingsToday: 0, gazeboBookingsToday: null, psParkBookingsToday: null, ordersToday: 7 });
  render(await DashboardPage());
  expect(getDashboardStats).toHaveBeenCalledWith(["dashboard", "cafe"]);
  expect(screen.getByText("Заказы сегодня")).toBeTruthy();
  const links = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
  expect(links.length).toBeGreaterThan(0);
  expect(links.every((href) => href === "/admin/cafe")).toBe(true);
  expect(screen.queryByText("SERVER")).toBeNull();
  expect(screen.queryByText("Бронирования сегодня")).toBeNull();
});
it("при ошибке нет ложных нулей и доступна повторная загрузка", async () => {
  vi.mocked(getDashboardStats).mockResolvedValue(null);
  render(await DashboardPage());
  expect(screen.getByRole("alert").textContent).toContain("Не удалось загрузить");
  expect(screen.getByRole("link", { name: "Повторить загрузку" }).getAttribute("href")).toBe("/admin/dashboard");
  expect(screen.queryByText("Заказы сегодня")).toBeNull();
});
