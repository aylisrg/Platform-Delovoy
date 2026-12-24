import { NextRequest } from "next/server";
import {
  apiResponse,
  apiError,
  apiUnauthorized,
  apiServerError,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import {
  getDayReport,
  getTodayShift,
  getUnfinishedPreviousShift,
  openShift,
  closeShift,
  recordShiftHandover,
  PSBookingError,
} from "@/modules/ps-park/service";
import { shiftActionSchema, shiftDateSchema, shiftHandoverSchema } from "@/modules/ps-park/validation";
import { toISODate } from "@/lib/format";
import { logAudit } from "@/lib/logger";

/**
 * GET /api/ps-park/shift?date=YYYY-MM-DD
 * Returns the day's shift status + report aggregation, plus the latest earlier
 * shift that was never closed or whose cash was never handed over.
 */
export async function GET(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) return apiUnauthorized();
    const denied = await requireAdminSection(session, "ps-park");
    if (denied) return denied;

    const { searchParams } = new URL(request.url);
    // «Сегодня» — московский день: по UTC до 03:00 это была бы вчерашняя смена.
    const parsed = shiftDateSchema.safeParse(searchParams.get("date") ?? toISODate(new Date()));
    if (!parsed.success) {
      return apiError("VALIDATION_ERROR", parsed.error.issues[0].message, 422);
    }
    const date = parsed.data;

    const [shift, report, previous] = await Promise.all([
      getTodayShift(date),
      getDayReport(date),
      getUnfinishedPreviousShift(date),
    ]);

    return apiResponse({ shift, report, previous });
  } catch {
    return apiServerError();
  }
}

/**
 * POST /api/ps-park/shift
 * Body:
 *   { action: "open"  | "close", date, notes? }
 *   { action: "handover", date, amount, recipient, note?, isCorrection? } —
 *     передача наличной выручки в бухгалтерию; пишет фактически переданную
 *     сумму и расхождение с расчётной. `isCorrection` — осознанное
 *     исправление уже записанной передачи (прежние значения уходят в журнал).
 */
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) return apiUnauthorized();
    const denied = await requireAdminSection(session, "ps-park");
    if (denied) return denied;

    const body = await request.json().catch(() => null);
    const input = shiftActionSchema.safeParse(body);
    if (!input.success) {
      return apiError("VALIDATION_ERROR", input.error.issues[0].message, 422);
    }
    const { action, date, notes } = input.data;

    const managerName = session.user.name ?? session.user.email ?? "Менеджер";

    if (action === "open") {
      const shift = await openShift(date, session.user.id, managerName);
      await logAudit(session.user.id, "shift.open", "ShiftHandover", shift.id, { moduleSlug: "ps-park", date });
      return apiResponse(shift);
    } else if (action === "close") {
      const shift = await closeShift(date, session.user.id, managerName, notes);
      await logAudit(session.user.id, "shift.close", "ShiftHandover", shift.id, {
        moduleSlug: "ps-park",
        date,
        cashTotal: shift.cashTotal,
        cardTotal: shift.cardTotal,
      });
      return apiResponse(shift);
    } else {
      const parsed = shiftHandoverSchema.safeParse(body);
      if (!parsed.success) {
        return apiError("VALIDATION_ERROR", parsed.error.issues[0].message, 422);
      }
      const shift = await recordShiftHandover(date, session.user.id, managerName, parsed.data);
      return apiResponse(shift);
    }
  } catch (error) {
    if (error instanceof PSBookingError) {
      // Конфликты состояния смены — 409, а не безликий 400: клиент по коду
      // понимает, что делать (закрыть смену / обновить экран).
      const conflictCodes = new Set([
        "SHIFT_ALREADY_OPEN",
        "SHIFT_ALREADY_CLOSED",
        "SHIFT_NOT_CLOSED",
        "ALREADY_HANDED_OVER",
        "HANDOVER_CHANGED",
      ]);
      const unprocessableCodes = new Set([
        "DISCREPANCY_NOTE_REQUIRED",
        "CORRECTION_NOTE_REQUIRED",
        "RECIPIENT_REQUIRED",
        "NOTHING_TO_CORRECT",
      ]);
      const status = error.code === "SHIFT_NOT_FOUND"
        ? 404
        : conflictCodes.has(error.code)
          ? 409
          : unprocessableCodes.has(error.code)
            ? 422
            : 400;
      return apiError(error.code, error.message, status);
    }
    return apiServerError();
  }
}
