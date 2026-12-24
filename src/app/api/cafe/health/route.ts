import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

/**
 * GET /api/cafe/health — module health check
 */
export async function GET() {
  try {
    const [menuCount, todayOrders] = await Promise.all([
      prisma.menuItem.count({
        where: { moduleSlug: "cafe", isAvailable: true, deletedAt: null },
      }),
      prisma.order.count({
        where: {
          moduleSlug: "cafe",
          createdAt: { gte: new Date(new Date().toISOString().split("T")[0]) },
          deletedAt: null,
        },
      }),
    ]);

    return NextResponse.json({
      module: "cafe",
      status: "healthy",
      timestamp: new Date().toISOString(),
      metrics: {
        activeMenuItems: menuCount,
        todayOrders,
      },
    });
  } catch (error) {
    // Проба публичная: текст ошибки называет адрес базы, поэтому он только в журнале.
    console.error("[cafe/health]", error);
    return NextResponse.json(
      {
        module: "cafe",
        status: "unhealthy",
        timestamp: new Date().toISOString(),
      },
      { status: 503 }
    );
  }
}
