import { describe, it, expect } from "vitest";
import { calendarDaysUntil } from "@/modules/rental/dates";

describe("calendarDaysUntil", () => {
  const due = new Date("2026-05-01T00:00:00Z");

  it("в день срока весь день «сегодня», а не просрочка", () => {
    expect(calendarDaysUntil(due, new Date("2026-05-01T06:00:00Z"))).toBe(0);
    expect(calendarDaysUntil(due, new Date("2026-05-01T20:59:00Z"))).toBe(0); // 23:59 МСК
  });

  it("граница суток — московская полночь", () => {
    expect(calendarDaysUntil(due, new Date("2026-04-30T20:59:00Z"))).toBe(1);
    expect(calendarDaysUntil(due, new Date("2026-04-30T21:30:00Z"))).toBe(0); // уже 1 мая в Москве
    expect(calendarDaysUntil(due, new Date("2026-05-01T21:30:00Z"))).toBe(-1);
  });
});
