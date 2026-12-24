import { NextRequest } from "next/server";
import {
  apiResponse,
  apiError,
  apiUnauthorized,
  apiServerError,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { takeAttempt } from "@/lib/rate-limit";
import { initiateDirectCall, TelephonyError } from "@/modules/telephony/service";
import { initiateDirectCallSchema } from "@/modules/telephony/validation";

/** Звонок платный и идёт на произвольный номер — общего лимита запросов мало. */
const CALLS_PER_MINUTE = 10;

/**
 * POST /api/telephony/call-direct
 * Initiate a direct outbound call to any phone number (e.g. tenant contact).
 * RBAC: раздел «Аренда» или «НеДеловой» — кнопка есть только в карточках арендаторов.
 */
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) return apiUnauthorized();

    const denied =
      (await requireAdminSection(session, "rental")) && (await requireAdminSection(session, "nedelovoy"));
    if (denied) return denied;

    const body = await request.json();
    const parsed = initiateDirectCallSchema.safeParse(body);
    if (!parsed.success) {
      return apiError(
        "VALIDATION_ERROR",
        parsed.error.issues[0]?.message ?? "Некорректные данные",
        422
      );
    }

    const attempt = await takeAttempt("call-direct", [
      { name: "user", subject: session.user.id, limit: CALLS_PER_MINUTE, windowSeconds: 60 },
    ]);
    if (!attempt.allowed) {
      return apiError("RATE_LIMIT_EXCEEDED", "Слишком много звонков подряд. Подождите минуту.", 429);
    }

    const { phone, tenantId, context } = parsed.data;

    const callLog = await initiateDirectCall(session.user.id, phone, {
      tenantId,
      context,
    });

    return apiResponse({
      callId: callLog.id,
      status: callLog.status,
      externalCallId: callLog.externalCallId,
      clientPhone: callLog.clientPhone,
    });
  } catch (error) {
    if (error instanceof TelephonyError) {
      return apiError(error.code, error.message, error.httpStatus);
    }
    console.error("[telephony/call-direct] Error:", error);
    return apiServerError();
  }
}
