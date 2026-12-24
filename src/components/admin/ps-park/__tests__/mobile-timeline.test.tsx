// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const sheet: { current: Record<string, unknown> | null } = { current: null };
vi.mock("../mobile-booking-sheet", () => ({
  MobileBookingSheet: (props: Record<string, unknown>) => {
    sheet.current = props;
    return null;
  },
}));
vi.mock("../booking-detail-card", () => ({ BookingDetailCard: () => null }));

import { MobileTimeline } from "../mobile-timeline";
import type { TimelineData } from "@/modules/ps-park/types";

const DATE = "2030-06-17";

function makeData(from: string, to: string): TimelineData {
  return {
    date: DATE,
    resources: [
      { id: "t-1", name: "Стол 1", description: null, capacity: 4, pricePerHour: 300, isActive: true, metadata: null },
    ],
    bookings: [
      {
        id: "b-1",
        resourceId: "t-1",
        startTime: new Date(`${DATE}T${from}:00+03:00`).toISOString(),
        endTime: new Date(`${DATE}T${to}:00+03:00`).toISOString(),
        status: "CONFIRMED",
        clientName: "Пётр",
        clientPhone: null,
        metadata: null,
        cashAmount: null,
        cardAmount: null,
      },
    ],
    hours: ["12:00", "13:00", "14:00", "15:00", "16:00", "17:00"],
    minBookingHours: 2,
  } as unknown as TimelineData;
}

describe("MobileTimeline (ps-park)", () => {
  afterEach(() => cleanup());

  it("бронь не по получасовой сетке видна в ленте", () => {
    render(<MobileTimeline initialData={makeData("13:15", "14:15")} initialDate={DATE} />);
    expect(screen.getByText("Пётр")).toBeTruthy();
    expect(screen.getByText("13:15–14:15")).toBeTruthy();
  });

  it("границы ленты, конец брони и минимум берутся из настроек модуля", () => {
    render(<MobileTimeline initialData={makeData("13:00", "14:00")} initialDate={DATE} />);
    expect(screen.queryByText("08:00")).toBeNull();
    expect(screen.queryByText("18:00")).toBeNull();

    fireEvent.click(screen.getByText("15:00"));
    expect(sheet.current).toMatchObject({ startTime: "15:00", maxEndTime: "18:00", minBookingHours: 2 });
  });
});
