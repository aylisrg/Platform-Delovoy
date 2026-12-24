import { after, NextRequest } from "next/server";
import {
  apiResponse,
  apiError,
  apiValidationError,
  apiServerError,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { rateLimit } from "@/lib/rate-limit";
import { createBroadcast, DuplicateBroadcastError, getCampaigns } from "@/modules/notifications/cohorts/broadcast";
import { broadcastSchema } from "@/modules/notifications/cohorts/validation";

export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    const denied = await requireAdminSection(session, "notifications");
    if (denied) return denied;

    // Only SUPERADMIN may broadcast
    if (session!.user.role !== "SUPERADMIN") {
      return apiError("FORBIDDEN", "Только суперадмин может отправлять рассылки", 403);
    }

    // Общий лимит на пользователя; от случайного повтора той же рассылки
    // защищает сама кампания (DuplicateBroadcastError).
    const limited = await rateLimit(request, "authenticated", session!.user.id);
    if (limited) return limited;

    const body = await request.json();
    const parsed = broadcastSchema.safeParse(body);
    if (!parsed.success) return apiValidationError(parsed.error.issues[0].message);

    const { campaign, run } = await createBroadcast(parsed.data, session!.user.id);
    after(run);
    return apiResponse(campaign);
  } catch (err) {
    if (err instanceof DuplicateBroadcastError) return apiError("BROADCAST_DUPLICATE", err.message, 409);
    return apiServerError(err instanceof Error ? err.message : undefined);
  }
}

export async function GET() {
  try {
    const session = await auth();
    const denied = await requireAdminSection(session, "notifications");
    if (denied) return denied;

    const campaigns = await getCampaigns(20);
    return apiResponse(campaigns);
  } catch (err) {
    return apiServerError(err instanceof Error ? err.message : undefined);
  }
}
