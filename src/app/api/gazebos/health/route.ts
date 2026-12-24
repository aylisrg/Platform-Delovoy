import { NextResponse } from "next/server";
import { ACTIVE_BOOKING_STATUSES } from "@/modules/booking/state-machine";
import { prisma } from "@/lib/db";

/**
 * GET /api/gazebos/health — module health check
 */
export async function GET() {
  try {
    const [resourceCount, todayBookings] = await Promise.all([
      prisma.resource.count({ where: { moduleSlug: "gazebos", isActive: true } }),
      prisma.booking.count({
        where: {
          moduleSlug: "gazebos",
          date: { gte: new Date(new Date().toISOString().split("T")[0]) },
          status: { in: ACTIVE_BOOKING_STATUSES },
          deletedAt: null,
        },
      }),
    ]);

    return NextResponse.json({
      module: "gazebos",
      status: "healthy",
      timestamp: new Date().toISOString(),
      metrics: {
        activeResources: resourceCount,
        todayBookings,
      },
    });
  } catch (error) {
    // Проба публичная: текст ошибки называет адрес базы, поэтому он только в журнале.
    console.error("[gazebos/health]", error);
    return NextResponse.json(
      {
        module: "gazebos",
        status: "unhealthy",
        timestamp: new Date().toISOString(),
      },
      { status: 503 }
    );
  }
}
