import { describe, expect, it } from "vitest";

import { upcomingDates } from "../dates";

describe("upcomingDates", () => {
  it("после полуночи по Москве первым стоит сегодняшний день, а не вчерашний по UTC", () => {
    const now = new Date("2026-12-24T21:30:00Z"); // 25 декабря, 00:30 МСК
    const dates = upcomingDates(7, now);
    expect(dates.map((d) => d.value)).toEqual([
      "2026-12-25", "2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31",
    ]);
    expect(dates[0].label).toContain("25");
  });
});
