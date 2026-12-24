import { NextRequest } from "next/server";
import { apiResponse, apiError, apiValidationError, apiServerError } from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { log, logAudit } from "@/lib/logger";
import { createBooking, BookingError } from "@/modules/gazebos/service";
import { createBookingSchema } from "@/modules/gazebos/validation";
import { InventoryError } from "@/modules/inventory/service";
import { trackServerGoal } from "@/lib/metrika-server";
import { getClientIp } from "@/lib/client-ip";
import { deriveSessionKeyFromHeaders, recordFunnelStep } from "@/modules/analytics/product-events";

/**
 * Достаёт totalPrice из Booking.metadata (JSON).
 * Возвращает null если нет — Метрика примет 0 как цену.
 */
function extractBookingPrice(metadata: unknown): number | null {
  if (!metadata || typeof metadata !== "object") return null;
  // Сервис хранит сумму строкой ("8800.00"), чтобы не терять копейки.
  const price = Number((metadata as { totalPrice?: unknown }).totalPrice ?? NaN);
  return Number.isFinite(price) ? price : null;
}

/**
 * POST /api/gazebos/book — create a new booking.
 *
 * Supports two modes:
 *   1. Authenticated: userId pulled from the session.
 *   2. Guest checkout: session absent, body must include guestName + guestPhone.
 *      Contact info is stored on the Booking row (clientName/clientPhone) so
 *      the manager can reach out.
 */
export async function POST(request: NextRequest) {
  try {
    const limited = await rateLimit(request, "public");
    if (limited) return limited;

    const session = await auth();
    const userId = session?.user?.id ?? null;

    const body = await request.json();
    const parsed = createBookingSchema.safeParse(body);
    if (!parsed.success) {
      return apiValidationError(parsed.error.issues[0].message);
    }

    // Guest branch needs contact info to be useful. We block the request here
    // (with a clear error) rather than at the schema level so authed callers
    // don't have to send empty guest fields.
    if (!userId && (!parsed.data.guestName || !parsed.data.guestPhone)) {
      return apiError(
        "GUEST_CONTACTS_REQUIRED",
        "Для бронирования без регистрации укажите имя и телефон",
        400
      );
    }

    // Обстоятельства акцепта берём из самого запроса, а не из тела: IP и
    // User-Agent, присланные клиентом, ничего не доказывают. IP — доверенный
    // X-Real-IP от nginx (Приложение № 3 оферты, п. 3.1).
    const booking = await createBooking(userId, parsed.data, {
      ip: getClientIp(request),
      userAgent: request.headers.get("user-agent"),
    });

    if (userId) {
      await logAudit(userId, "booking.create", "Booking", booking.id, {
        resourceId: parsed.data.resourceId,
        date: parsed.data.date,
        startTime: parsed.data.startTime,
        endTime: parsed.data.endTime,
      });
    } else {
      // Guest bookings aren't tied to a User row, so they can't land in AuditLog.
      // SystemEvent keeps an INFO-level trace for the admin dashboard.
      await log.info("gazebos", "Guest booking created", {
        bookingId: booking.id,
        resourceId: parsed.data.resourceId,
        date: parsed.data.date,
        guestPhone: parsed.data.guestPhone,
      });
    }

    // Server-side трекинг в Я.Метрику — клиентский reachGoal часто режется AdBlock/ITP.
    // См. issue #225. Fire-and-forget, не блокирует ответ.
    trackServerGoal({
      request,
      target: "gazebo_booking_success",
      price: extractBookingPrice(booking.metadata),
    });

    // First-party воронка (US-1 эпика #583, ADR 2026-09-16) — та же точка,
    // тот же fire-and-forget паттерн, что и trackServerGoal выше.
    recordFunnelStep({
      funnel: "gazebos",
      step: "submitted",
      sessionKey: deriveSessionKeyFromHeaders(request.headers),
      entityId: booking.id,
    });

    // Сырой токен управления бронью наружу не отдаём — он уходит клиенту
    // единственным путём, письмом после подтверждения оплаты.
    const { manageToken: _manageToken, ...publicBooking } = booking;
    return apiResponse(publicBooking, undefined, 201);
  } catch (error) {
    if (error instanceof BookingError) {
      return apiError(error.code, error.message);
    }
    if (error instanceof InventoryError) {
      return apiError(error.code, error.message, 400);
    }
    return apiServerError();
  }
}
