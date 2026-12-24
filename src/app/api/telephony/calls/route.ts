import { NextRequest } from "next/server";
import {
  apiResponse,
  apiUnauthorized,
  apiServerError,
  apiValidationError,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { listCalls } from "@/modules/telephony/service";
import { callFilterSchema } from "@/modules/telephony/validation";

/**
 * GET /api/telephony/calls — list call logs with filtering
 * RBAC: раздел «Звонки», как у страницы /admin/telephony. У части звонков нет
 * привязки к направлению, поэтому раздел направления журнал не открывает.
 * Query params: bookingId?, moduleSlug?, status?, dateFrom?, dateTo?, page?, perPage?
 */
export async function GET(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) return apiUnauthorized();
    const denied = await requireAdminSection(session, "telephony");
    if (denied) return denied;

    const { searchParams } = request.nextUrl;
    const rawFilter = Object.fromEntries(searchParams.entries());

    const parsed = callFilterSchema.safeParse(rawFilter);
    if (!parsed.success) {
      return apiValidationError("Проверьте фильтры журнала звонков");
    }

    const result = await listCalls(parsed.data);

    return apiResponse(result.calls, {
      page: result.page,
      perPage: result.perPage,
      total: result.total,
    });
  } catch {
    return apiServerError();
  }
}
