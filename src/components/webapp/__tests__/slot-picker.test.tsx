// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("../TelegramProvider", () => ({
  useTelegram: () => ({ haptic: { selection: vi.fn(), impact: vi.fn(), notification: vi.fn() } }),
}));

import { SlotPicker, type TimeSlot } from "../SlotPicker";

const hour = (h: number) => `${String(h).padStart(2, "0")}:00`;
/** Слоты с 10:00 до 16:00; busy — занятые часы начала. */
const day = (...busy: number[]): TimeSlot[] =>
  Array.from({ length: 6 }, (_, i) => 10 + i).map((h) => ({
    time: hour(h),
    endTime: hour(h + 1),
    available: !busy.includes(h),
  }));
const flush = () => act(async () => {});
const button = (name: string) => screen.getAllByRole("button", { name })[0] as HTMLButtonElement;
const endTimes = () => {
  const heading = screen.queryByText("Время окончания");
  const grid = heading?.parentElement?.querySelector(".grid");
  return Array.from(grid?.querySelectorAll("button") ?? []).map((b) => b.textContent);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // 00:30 по Москве — в UTC ещё предыдущие сутки
  vi.setSystemTime(new Date("2026-12-23T21:30:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SlotPicker", () => {
  it("«Сегодня» — московская дата, а не дата по UTC", async () => {
    const fetchSlots = vi.fn().mockResolvedValue(day());
    render(<SlotPicker fetchSlots={fetchSlots} onSelect={vi.fn()} />);
    await flush();
    expect(fetchSlots).toHaveBeenCalledWith("2026-12-24");
    expect(screen.getByRole("button", { name: /Сегодня/ }).textContent).toContain("24");
  });

  it("смена даты сбрасывает выбор и у страницы", async () => {
    const onSelect = vi.fn();
    render(<SlotPicker fetchSlots={async () => day()} onSelect={onSelect} />);
    await flush();
    fireEvent.click(button("12:00"));
    expect(onSelect).toHaveBeenLastCalledWith("2026-12-24", "12:00", "13:00");
    fireEvent.click(screen.getByRole("button", { name: /Завтра/ }));
    expect(onSelect).toHaveBeenLastCalledWith("2026-12-25", "", "");
    await flush();
    expect(endTimes()).toEqual([]);
  });

  it("запоздавший ответ за прошлую дату не подменяет текущую", async () => {
    const pending = new Map<string, (slots: TimeSlot[]) => void>();
    const fetchSlots = (date: string) =>
      new Promise<TimeSlot[]>((resolve) => pending.set(date, resolve));
    render(<SlotPicker fetchSlots={fetchSlots} onSelect={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Завтра/ }));
    await act(async () => pending.get("2026-12-25")?.(day(12)));
    await act(async () => pending.get("2026-12-24")?.(day()));
    expect(button("12:00").disabled).toBe(true);
  });

  it("окончание — конец слота: последний час можно взять, занятый перешагнуть нельзя", async () => {
    render(<SlotPicker fetchSlots={async () => day(13)} onSelect={vi.fn()} />);
    await flush();
    fireEvent.click(button("10:00"));
    expect(endTimes()).toEqual(["11:00", "12:00", "13:00"]);
    fireEvent.click(button("15:00"));
    expect(endTimes()).toEqual(["16:00"]);
  });

  it("час, после которого не набирается минимум, началом не предлагается", async () => {
    render(<SlotPicker fetchSlots={async () => day(13)} onSelect={vi.fn()} minHours={3} />);
    await flush();
    expect(button("10:00").disabled).toBe(false);
    expect(button("11:00").disabled).toBe(true);
    expect(button("14:00").disabled).toBe(true);
  });

  it("сбой загрузки не выглядит как «всё занято», запрос можно повторить", async () => {
    const fetchSlots = vi.fn().mockRejectedValueOnce(new Error("net")).mockResolvedValue(day());
    render(<SlotPicker fetchSlots={fetchSlots} onSelect={vi.fn()} />);
    await flush();
    expect(screen.getByText("Не удалось загрузить время")).toBeTruthy();
    fireEvent.click(button("Обновить"));
    await flush();
    expect(button("10:00").disabled).toBe(false);
  });
});
