import { describe, expect, it } from "vitest";
import { getAnalyticsRange } from "../analytics-range";

describe("getAnalyticsRange", () => {
  it("последний день — сегодня по Москве, даже когда в UTC ещё вчера", () => {
    const range = getAnalyticsRange("week", new Date("2026-10-28T22:30:00Z")); // 29.10 01:30 МСК

    expect(range.to.toISOString()).toBe("2026-10-29T00:00:00.000Z");
    expect(range.from.toISOString()).toBe("2026-10-22T00:00:00.000Z");
    expect(range.fromInstant.toISOString()).toBe("2026-10-21T21:00:00.000Z");
    expect(range.days).toBe(8);
  });

  it("месяц и квартал отсчитываются календарными месяцами", () => {
    const now = new Date("2026-10-15T12:00:00Z");
    expect(getAnalyticsRange("month", now).from.toISOString()).toBe("2026-09-15T00:00:00.000Z");
    expect(getAnalyticsRange("quarter", now).from.toISOString()).toBe("2026-07-15T00:00:00.000Z");
  });
});
