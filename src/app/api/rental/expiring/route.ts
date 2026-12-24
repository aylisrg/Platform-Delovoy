import { NextRequest } from "next/server";
import { apiResponse, apiServerError, requireAdminSection } from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { getExpiringContracts } from "@/modules/rental/service";

/**
 * GET /api/rental/expiring — contracts expiring in the next N days (default 30)
 * Required by CLAUDE.md API standards
 */
export async function GET(request: NextRequest) {
  try {
    const session = await auth();
    const denied = await requireAdminSection(session, "rental");
    if (denied) return denied;

    const daysParam = request.nextUrl.searchParams.get("days");
    const days = daysParam ? parseInt(daysParam, 10) : 30;

    const contracts = await getExpiringContracts(isNaN(days) ? 30 : days);
    return apiResponse(contracts);
  } catch {
    return apiServerError();
  }
}
