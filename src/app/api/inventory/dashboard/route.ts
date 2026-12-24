import {
  apiResponse,
  apiUnauthorized,
  apiForbidden,
  apiServerError,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { getInventoryDashboard } from "@/modules/inventory/service-v2";

export async function GET() {
  try {
    const session = await auth();
    if (!session?.user) return apiUnauthorized();
    const denied = await requireAdminSection(session, "inventory");
    if (denied) return denied;
    if (session.user.role !== "SUPERADMIN") return apiForbidden();

    const data = await getInventoryDashboard();
    return apiResponse(data);
  } catch {
    return apiServerError();
  }
}
