// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DarkAvailabilityGrid } from "../dark-availability-grid";
import { MobileTimeline } from "@/components/admin/ps-park/mobile-timeline";
import { TimelineGrid } from "@/components/admin/ps-park/timeline-grid";
import type { DayAvailability, TimelineData } from "@/modules/ps-park/types";

vi.mock("@/lib/metrika", () => ({ reachGoal: vi.fn() }));
vi.mock("@/lib/funnel-beacon", () => ({ sendFunnelBeacon: vi.fn() }));
vi.mock("@/components/admin/ps-park/booking-detail-card", () => ({ BookingDetailCard: () => null }));
vi.mock("@/components/admin/ps-park/mobile-booking-sheet", () => ({ MobileBookingSheet: () => <div>BOOKING_FORM</div> }));
vi.mock("@/components/admin/ps-park/quick-booking-popover", () => ({ QuickBookingPopover: () => <div>BOOKING_FORM</div> }));
vi.mock("@/components/admin/shared/print-day-sheet", () => ({ PrintDaySheet: () => null }));
vi.mock("@/components/admin/shared/week-schedule-grid", () => ({ WeekScheduleGrid: () => null }));
const resource = { id: "table-1", name: "Первый день", description: null, pricePerHour: 500, capacity: 4, isActive: true, metadata: null };
function availability(name: string): DayAvailability[] {
  return [{ resource: { ...resource, name }, slots: [{ startTime: "10:00", endTime: "11:00", isAvailable: true }] }] as unknown as DayAvailability[];
}
function timeline(name: string): TimelineData {
  return { date: "2030-01-10", resources: [{ ...resource, name }], bookings: [], hours: ["10:00", "11:00"], minBookingHours: 1 };
}
function response(data: unknown, success = true): Response { return { ok: success, json: async () => ({ success, data }) } as Response; }
function deferred() {
  let resolve!: (value: Response) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<Response>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
const cases = [
  { name: "публичное расписание", show: () => render(<DarkAvailabilityGrid initialAvailability={availability("Первый день")} initialDate="2030-01-10" offer={{ slug: "test-v1" }} />), data: availability },
  { name: "мобильная админка", show: () => render(<MobileTimeline initialData={timeline("Первый день")} initialDate="2030-01-10" />), data: timeline },
  { name: "десктопная админка", show: () => render(<TimelineGrid initialData={timeline("Первый день")} initialDate="2030-01-10" />), data: timeline },
];
beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => { cleanup();
    history.replaceState(null, "", "/"); vi.unstubAllGlobals(); });
describe.each(cases)("$name — смена даты", ({ show, data }) => {
  it.each(["network", "api"])("скрывает старые слоты и позволяет повторить после ошибки %s", async (kind) => {
    const pending = deferred();
    vi.mocked(fetch).mockReturnValueOnce(pending.promise);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Следующий день" }));
    expect(screen.queryByText("Первый день")).toBeNull();
    expect(screen.queryByText("BOOKING_FORM")).toBeNull();
    await act(async () => { if (kind === "network") pending.reject(new Error("offline")); else pending.resolve(response(null, false)); });
    expect(screen.getByRole("alert").textContent).toContain("Не удалось загрузить расписание");
    expect(screen.queryByText("Первый день")).toBeNull();
    vi.mocked(fetch).mockResolvedValueOnce(response(data("Второй день")));
    fireEvent.click(screen.getByRole("button", { name: "Повторить загрузку" }));
    expect(await screen.findByText("Второй день")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(fetch).toHaveBeenLastCalledWith(expect.stringContaining("date=2030-01-11"));
  });
  it.each(["success", "error"])("поздний ответ %s не заменяет актуальный день", async (kind) => {
    const first = deferred(); const second = deferred();
    vi.mocked(fetch).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    show();
    fireEvent.click(screen.getByRole("button", { name: "Следующий день" }));
    fireEvent.click(screen.getByRole("button", { name: "Следующий день" }));
    await act(async () => { second.resolve(response(data("Третий день"))); });
    await act(async () => { if (kind === "success") first.resolve(response(data("Второй день"))); else first.reject(new Error("late error")); });
    expect(screen.getByText("Третий день")).toBeTruthy();
    expect(screen.queryByText("Второй день")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByLabelText("Дата бронирования") as HTMLInputElement).value).toBe("2030-01-12");
  });
});
