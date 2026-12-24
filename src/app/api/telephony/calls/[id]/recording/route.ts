import { NextRequest } from "next/server";
import {
  apiResponse,
  apiUnauthorized,
  apiNotFound,
  apiError,
  apiServerError,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { getCallLog, getRecordingUrl } from "@/modules/telephony/service";

/**
 * GET /api/telephony/calls/:id/recording — get recording URL for a call
 * RBAC: раздел «Звонки», как у страницы /admin/telephony.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user?.id) return apiUnauthorized();

    const denied = await requireAdminSection(session, "telephony");
    if (denied) return denied;

    const { id } = await params;
    const callLog = await getCallLog(id);
    if (!callLog) return apiNotFound("Звонок не найден");

    const recordingUrl = await getRecordingUrl(id);
    if (!recordingUrl) {
      return apiError(
        "NO_RECORDING",
        callLog.status === "COMPLETED"
          ? "Запись обрабатывается"
          : "Запись недоступна",
        404
      );
    }

    return apiResponse({
      callId: id,
      recordingUrl,
      expiresAt: null,
    });
  } catch {
    return apiServerError();
  }
}
