import { describe, expect, it } from "vitest";
import { moscowDayRange } from "../moscow-day-range";

describe("moscowDayRange", () => {
  it("границы суток — московская полночь, последний день входит целиком", () => {
    expect(moscowDayRange("2026-12-01", "2026-12-02")).toEqual({
      gte: new Date("2026-11-30T21:00:00.000Z"),
      lt: new Date("2026-12-02T21:00:00.000Z"),
    });
  });

  it("ночная операция 01:30 МСК попадает в свой день, а не в предыдущий", () => {
    const at = new Date("2026-12-01T22:30:00.000Z"); // 02.12 01:30 МСК
    const { gte, lt } = moscowDayRange("2026-12-02", "2026-12-02");
    expect(at >= gte! && at < lt!).toBe(true);
  });

  it("без дат не ограничивает", () => {
    expect(moscowDayRange(undefined, null)).toEqual({});
  });
});
