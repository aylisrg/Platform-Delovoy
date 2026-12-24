import { NextRequest } from "next/server";
import {
  apiResponse,
  apiUnauthorized,
  apiServerError,
  apiNotFound,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { getAudit, InventoryError } from "@/modules/inventory/service-v2";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) return apiUnauthorized();
    const denied = await requireAdminSection(session, "inventory");
    if (denied) return denied;

    const { id } = await params;
    const audit = await getAudit(id);
    return apiResponse(audit);
  } catch (error) {
    if (error instanceof InventoryError && error.code === "AUDIT_NOT_FOUND") return apiNotFound(error.message);
    return apiServerError();
  }
}
