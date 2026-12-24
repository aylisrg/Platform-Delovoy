// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ManageBooking } from "../manage-booking";
import type { ManagedBookingView } from "@/modules/booking/manage";
vi.mock("@/components/public/dashboard/tracking", () => ({
  trackDashboard: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function makeView(overrides: Partial<ManagedBookingView> = {}): ManagedBookingView {
  return {
    number: "БП-001",
    resourceName: "Беседка",
    date: "2026-12-01",
    startTime: "12:00",
    endTime: "16:00",
    status: "PENDING",
    guestName: null,
    totalPrice: 5000,
    paidAmount: 0,
    items: [],
    offer: { slug: "v1", number: 1 },
    refund: { paidAmount: 0, refundAmount: 0, deductions: [], hoursUntilStart: 48 },
    reschedule: { allowed: false, reason: "Перенос через администратора" },
    paymentUrl: null,
    acceptanceRequired: false,
    ...overrides,
  };
}

const RETRY = "Получить ссылку на оплату";

it("по ссылке из письма даёт повторить оплату, если платёж не создался", () => {
  render(<ManageBooking token="t" initial={makeView()} />);
  expect(screen.getByText(RETRY)).toBeTruthy();
});

it.each([
  ["бронь уже оплачена", { paidAmount: 5000 }],
  ["время брони началось", { refund: { paidAmount: 0, refundAmount: 0, deductions: [], hoursUntilStart: -1 } }],
  ["ссылка на оплату действует", { paymentUrl: "https://pay" }],
  ["бронь подтверждена", { status: "CONFIRMED" as const }],
])("не предлагает получить ссылку на оплату: %s", (_name, overrides) => {
  render(<ManageBooking token="t" initial={makeView(overrides)} />);
  expect(screen.queryByText(RETRY)).toBeNull();
});

it.each(["CHECKED_IN", "COMPLETED", "NO_SHOW"] as const)("не предлагает отменить бронь в статусе %s", (status) => {
  render(<ManageBooking token="t" initial={makeView({ status })} />);
  expect(screen.queryByTestId("cancel-booking")).toBeNull();
});

it("показывает штраф и отменяет только после подтверждения", async () => {
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce({
      json: async () => ({
        success: true,
        data: { confirmationRequired: true, refund: makeView().refund, penaltyAmount: 1500 },
      }),
    })
    .mockResolvedValueOnce({ json: async () => ({ success: true, data: { cancelled: true } }) });
  vi.stubGlobal("fetch", fetchMock);
  render(<ManageBooking token="t" initial={makeView({ status: "CONFIRMED" })} />);

  fireEvent.click(screen.getByTestId("cancel-booking"));
  const confirm = await screen.findByText(/Подтвердить отмену — штраф 1\s500 ₽/);
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ action: "cancel", confirmRefund: false });

  fireEvent.click(confirm);
  await screen.findByText(/отменено/);
  expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ action: "cancel", confirmRefund: true });
});

it("does not describe an on-site payment as an unpaid booking", () => {
  const view: ManagedBookingView = {
    number: "БП-001",
    resourceName: "Беседка",
    date: "2026-12-01",
    startTime: "12:00",
    endTime: "13:00",
    status: "CONFIRMED",
    guestName: null,
    totalPrice: 5000,
    paidAmount: 1000,
    items: [],
    offer: null,
    refund: {
      paidAmount: 0,
      refundAmount: 0,
      deductions: [],
      hoursUntilStart: 48,
    },
    reschedule: { allowed: false, reason: "Перенос через администратора" },
    paymentUrl: null,
    acceptanceRequired: false,
  };
  render(<ManageBooking initial={view} endpoint="/api/profile/bookings/b1" />);
  expect(screen.getByText(/получено.*на месте/)).toBeTruthy();
  expect(screen.queryByText(/Оплата по брони не проходила/)).toBeNull();
});
