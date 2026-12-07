import { prisma } from "@/lib/db";
import { gazeboBookingRevenue } from "@/modules/gazebos/pricing";
import { businessDay, businessWindow, previousBusinessMonth } from "./business-dates";
import { getBusinessReport } from "./business-service";
import type { BusinessOverviewPeriod } from "./business-types";

export async function getBusinessOverview(period: BusinessOverviewPeriod, now = new Date()) {
  const range = period === "last-month" ? previousBusinessMonth(businessDay(now)) : period;
  const { start, end } = businessWindow(range, now);
  const [report, completed, resources] = await Promise.all([
    getBusinessReport(range, now, false, "day"),
    prisma.booking.findMany({
      where: { moduleSlug: "gazebos", status: "COMPLETED", deletedAt: null, startTime: { gte: start, lt: end } },
      select: { metadata: true, resourceId: true, startTime: true, endTime: true },
    }),
    prisma.resource.findMany({
      where: { moduleSlug: "gazebos", isActive: true }, select: { id: true, pricePerHour: true },
    }),
  ]);

  const rates = new Map(resources.map(resource => [resource.id, resource.pricePerHour]));
  let earnedKopeks = 0, estimated = 0, unpriced = 0;
  for (const booking of completed) {
    const rate = rates.get(booking.resourceId);
    const value = gazeboBookingRevenue(booking, rate == null ? null : Number(rate));
    earnedKopeks += value.kopeks;
    if (value.source === "hourly") estimated++;
    if (value.source === "unknown") unpriced++;
  }

  return {
    period: report.period,
    totals: report.totals,
    unpostedOnline: report.quality.gazeboUnpostedOnline,
    previous: { receipts: report.previous.receipts, ...report.previousActivity },
    gazeboRevenue: { amount: earnedKopeks / 100, estimated, unpriced, completed: completed.length },
    directions: report.lines.map(line => ({
      slug: line.slug, label: line.label, receipts: line.receipts,
      count: line.slug === "cafe" ? line.orders : line.bookings,
    })),
    days: report.series.rows.map(day => ({
      date: day.from, receipts: day.receipts,
      bookings: day.lines.gazebos.operations + day.lines["ps-park"].operations,
      orders: day.lines.cafe.operations,
    })),
  };
}

export type BusinessOverview = Awaited<ReturnType<typeof getBusinessOverview>>;
