// @vitest-environment jsdom
//
// Списки и сводки с фильтрами: ответы приходят не по порядку, и старый не
// должен оставлять свои строки под новым фильтром. Сбой — не «нет данных».
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { role: "SUPERADMIN" } } }) }));

import { AnalyticsDashboard } from "../analytics-dashboard";
import { GazeboBookingHistoryTable } from "../../gazebos/booking-history-table";
import { PSParkBookingHistoryTable } from "../../ps-park/ps-park-booking-history-table";
import { RecentBookingsTable } from "../../ps-park/recent-bookings-table";

type Reply = { url: string; send: (body: unknown) => Promise<void> };
let requests: Reply[];

beforeEach(() => {
  requests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => new Promise((resolve) => {
      requests.push({
        url,
        send: (body) => act(async () => resolve({ ok: true, json: async () => body })),
      });
    })),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

const booking = (clientName: string) => ({
  id: clientName,
  date: "2026-12-24",
  startTime: "2026-12-24T10:00:00.000Z",
  endTime: "2026-12-24T12:00:00.000Z",
  status: "CONFIRMED",
  clientName,
});

describe.each([
  ["беседки", GazeboBookingHistoryTable],
  ["Плей Парк", PSParkBookingHistoryTable],
])("История броней: %s", (_name, Table) => {
  it("поздний ответ под старым фильтром отбрасывается", async () => {
    render(<Table />);
    fireEvent.change(screen.getByDisplayValue("Все статусы"), { target: { value: "CONFIRMED" } });
    const [old, fresh] = requests;
    expect(fresh.url).toContain("status=CONFIRMED");

    await fresh.send({ success: true, data: [booking("Новый")], meta: { total: 1 } });
    await old.send({ success: true, data: [booking("Старый")], meta: { total: 40 } });

    expect(screen.getByText("Новый")).toBeTruthy();
    expect(screen.queryByText("Старый")).toBeNull();
  });

  it("сбой показан как сбой, с повтором", async () => {
    render(<Table />);
    await requests[0].send({ success: false });
    expect(screen.getByRole("alert").textContent).toContain("Не удалось загрузить брони");
    expect(screen.queryByText("Нет бронирований")).toBeNull();

    fireEvent.click(screen.getByText("Повторить загрузку"));
    await requests[1].send({ success: true, data: [booking("Иван")], meta: { total: 1 } });
    expect(screen.getByText("Иван")).toBeTruthy();
  });
});

describe("AnalyticsDashboard", () => {
  const stats = (totalBookings: number) => ({
    totalBookings,
    completedBookings: 0,
    cancelledBookings: 0,
    totalRevenue: 0,
    averageCheck: 0,
    occupancyRate: 0,
    byDay: [],
    byResource: [],
    topHours: [],
  });

  it("поздний ответ за прошлый период не подменяет выбранный; сбой виден", async () => {
    render(<AnalyticsDashboard moduleSlug="gazebos" resourcesLabel="беседки" />);
    await requests[0].send({ success: true, data: stats(30) });
    fireEvent.click(screen.getByText("Квартал"));
    fireEvent.click(screen.getByText("Неделя"));
    const [, quarter, week] = requests;

    await week.send({ success: true, data: stats(7) });
    await quarter.send({ success: true, data: stats(90) });
    expect(screen.getByText("7")).toBeTruthy();
    expect(screen.queryByText("90")).toBeNull();
    expect(screen.getByText("Популярные беседки")).toBeTruthy();

    fireEvent.click(screen.getByText("Месяц"));
    await requests[3].send({ success: false });
    expect(screen.getByRole("alert").textContent).toContain("за прошлый выбранный период");
  });
});

describe("RecentBookingsTable", () => {
  it("ошибка загрузки чека показана, а не проглочена", async () => {
    render(
      <RecentBookingsTable
        bookings={[{ ...booking("Иван"), status: "COMPLETED", clientPhone: null, userName: null, userEmail: null, userPhone: null, resourceId: "t-1", hasBill: true }]}
        resourceMap={{ "t-1": "Стол 1" }}
      />,
    );
    fireEvent.click(screen.getByText("Иван"));
    await requests[0].send({ success: false, error: { message: "Чек не найден" } });
    expect(screen.getByRole("alert").textContent).toContain("Чек не найден");
  });
});
