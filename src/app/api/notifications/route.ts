import { NextRequest } from "next/server";
import { apiForbidden, apiResponse, apiServerError, apiUnauthorized } from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/db";

/**
 * GET /api/notifications — get upcoming bookings that need reminders
 * Monitoring endpoint, SUPERADMIN only: в списке брони всех направлений
 * с контактами клиентов.
 */
export async function GET(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) return apiUnauthorized();
    if (session.user.role !== "SUPERADMIN") return apiForbidden();

    const now = new Date();
    const oneHourLater = new Date(now.getTime() + 60 * 60 * 1000);

    // Find bookings starting in the next hour that are confirmed
    const upcomingBookings = await prisma.booking.findMany({
      where: {
        status: "CONFIRMED",
        startTime: {
          gte: now,
          lte: oneHourLater,
        },
      },
      // Явный select: в строке брони лежат хеш токена управления и следы
      // акцепта оферты (IP, User-Agent) — наружу они не нужны.
      select: {
        id: true,
        moduleSlug: true,
        resourceId: true,
        userId: true,
        date: true,
        startTime: true,
        endTime: true,
        status: true,
        clientName: true,
        clientPhone: true,
        createdAt: true,
        user: { select: { name: true, email: true } },
      },
      orderBy: { startTime: "asc" },
    });

    const moduleParam = request.nextUrl.searchParams.get("module");
    const filtered = moduleParam
      ? upcomingBookings.filter((b) => b.moduleSlug === moduleParam)
      : upcomingBookings;

    return apiResponse(filtered, { total: filtered.length });
  } catch {
    return apiServerError();
  }
}
