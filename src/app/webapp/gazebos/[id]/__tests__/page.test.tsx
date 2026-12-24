// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const telegram = vi.hoisted(() => ({
  ready: true,
  apiFetch: vi.fn(),
  showBackButton: vi.fn(),
  onBackButtonClick: vi.fn(),
  haptic: { selection: vi.fn(), impact: vi.fn(), notification: vi.fn() },
}));
vi.mock("next/navigation", () => {
  const router = { push: vi.fn(), back: vi.fn() };
  const params = { id: "g1" };
  return { useParams: () => params, useRouter: () => router };
});
vi.mock("@/components/webapp/TelegramProvider", () => ({ useTelegram: () => telegram }));

import type { AvailabilityResponse } from "@/modules/gazebos/types";
import GazeboBookingPage from "../page";

const slot = (h: number, isAvailable = true) => ({
  startTime: `${h}:00`,
  endTime: `${h + 1}:00`,
  isAvailable,
});
// Тип — из модуля: разойдётся ответ API со страницей, упадёт проверка типов.
const availability: Pick<AvailabilityResponse, "minBookingHours" | "openHour" | "closeHour"> & {
  resources: Pick<AvailabilityResponse["resources"][number], "date" | "slots">[];
} = {
  minBookingHours: 2,
  openHour: 10,
  closeHour: 14,
  resources: [{ date: "2026-12-24", slots: [slot(10), slot(11), slot(12, false), slot(13)] }],
};

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => ({
      json: async () => ({
        success: true,
        data: url.includes("/availability")
          ? availability
          : { id: "g1", name: "Беседка №1", description: null, capacity: 10, pricePerHour: "500", metadata: null },
      }),
    })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("страница беседки в Mini App", () => {
  it("показывает слоты из ответа API и минимум часов из настроек модуля", async () => {
    render(<GazeboBookingPage />);
    await act(async () => {});
    await act(async () => {});
    expect(screen.getByText("Минимальное бронирование — 2 ч.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "10:00" }));
    expect(screen.getByRole("button", { name: "Далее — 10:00 – 12:00" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "13:00" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("после смены даты кнопки «Далее» со старым временем нет", async () => {
    render(<GazeboBookingPage />);
    await act(async () => {});
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "10:00" }));
    fireEvent.click(screen.getByRole("button", { name: /Завтра/ }));
    expect(screen.queryByRole("button", { name: /Далее/ })).toBeNull();
  });
});
