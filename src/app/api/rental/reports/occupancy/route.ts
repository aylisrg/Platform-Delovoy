import { apiResponse, apiServerError, requireAdminSection } from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { getOccupancyReport } from "@/modules/rental/service";

/**
 * GET /api/rental/reports/occupancy — occupancy by building (MANAGER/SUPERADMIN)
 */
export async function GET() {
  try {
    const session = await auth();
    const denied = await requireAdminSection(session, "rental");
    if (denied) return denied;

    const report = await getOccupancyReport();
    return apiResponse(report);
  } catch {
    return apiServerError();
  }
}
