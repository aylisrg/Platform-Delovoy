// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { contiguousRange, DurationPicker } from "../duration-picker";
const slots = Array.from({ length: 10 }, (_, i) => ({
  startTime: `${10 + i}:00`,
  endTime: `${11 + i}:00`,
  isAvailable: i !== 4,
}));
afterEach(cleanup);
it("retains the manually selected duration when changing the start", () => {
  const select = vi.fn();
  const free = slots.map((slot) => ({ ...slot, isAvailable: true }));
  render(
    <DurationPicker
      slots={free}
      selected={["10:00", "11:00", "12:00"]}
      durations={[1, 2, 3]}
      name="Плей Парк"
      onSelect={select}
    />,
  );
  fireEvent.change(screen.getByLabelText("Начало: Плей Парк"), {
    target: { value: "11:00" },
  });
  expect(select).toHaveBeenCalledWith(["11:00", "12:00", "13:00"]);
});
it("rejects ranges crossing busy time, a schedule gap or closing time", () => {
  expect(contiguousRange(slots, "10:00", 4)).toEqual([
    "10:00",
    "11:00",
    "12:00",
    "13:00",
  ]);
  expect(contiguousRange(slots, "11:00", 4)).toBeNull();
  expect(contiguousRange(slots, "18:00", 4)).toBeNull();
  expect(contiguousRange([slots[0], slots[2]], "10:00", 2)).toBeNull();
});
it("only offers valid durations and sends the whole contiguous selection", () => {
  const select = vi.fn();
  render(
    <DurationPicker
      slots={slots}
      selected={[]}
      durations={[4, 6]}
      name="Беседка 1"
      onSelect={select}
    />,
  );
  expect(
    (
      screen.getByRole("button", {
        name: "Беседка 1: 6 ч.",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Беседка 1: 4 ч." }));
  expect(select).toHaveBeenCalledWith(["10:00", "11:00", "12:00", "13:00"]);
  fireEvent.change(screen.getByLabelText("Начало: Беседка 1"), {
    target: { value: "15:00" },
  });
  expect(select).toHaveBeenLastCalledWith(["15:00", "16:00", "17:00", "18:00"]);
});
