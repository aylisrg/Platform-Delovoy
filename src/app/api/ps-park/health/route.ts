import { NextResponse } from "next/server";
import { ACTIVE_BOOKING_STATUSES } from "@/modules/booking/state-machine";
import { prisma } from "@/lib/db";

/**
 * GET /api/ps-park/health — module health check
 */
export async function GET() {
  try {
    const [resourceCount, todayBookings] = await Promise.all([
      prisma.resource.count({ where: { moduleSlug: "ps-park", isActive: true } }),
      prisma.booking.count({
        where: {
          moduleSlug: "ps-park",
          date: { gte: new Date(new Date().toISOString().split("T")[0]) },
          status: { in: ACTIVE_BOOKING_STATUSES },
          deletedAt: null,
        },
      }),
    ]);

    return NextResponse.json({
      module: "ps-park",
      status: "healthy",
      timestamp: new Date().toISOString(),
      metrics: {
        activeResources: resourceCount,
        todayBookings,
      },
    });
  } catch (error) {
    // Проба публичная: текст ошибки называет адрес базы, поэтому он только в журнале.
    console.error("[ps-park/health]", error);
    return NextResponse.json(
      {
        module: "ps-park",
        status: "unhealthy",
        timestamp: new Date().toISOString(),
      },
      { status: 503 }
    );
  }
}
