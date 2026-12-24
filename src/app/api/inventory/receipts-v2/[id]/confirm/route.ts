import { NextRequest } from "next/server";
import {
  apiResponse,
  apiError,
  apiUnauthorized,
  apiForbidden,
  apiServerError,
  apiNotFound,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { logAudit } from "@/lib/logger";
import { confirmReceipt, InventoryError } from "@/modules/inventory/service-v2";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user?.id) return apiUnauthorized();
    const { role } = session.user;
    const denied = await requireAdminSection(session, "inventory");
    if (denied) return denied;
    if (role !== "SUPERADMIN" && role !== "ADMIN") return apiForbidden();

    const { id } = await params;

    const result = await confirmReceipt(id, session.user.id);

    await logAudit(session.user.id, "inventory.receipt.confirm", "StockReceipt", id, {
      batchIds: result.batchIds,
    });

    return apiResponse(result);
  } catch (error) {
    if (error instanceof InventoryError) {
      if (error.code === "RECEIPT_NOT_FOUND") return apiNotFound(error.message);
      return apiError(error.code, error.message);
    }
    return apiServerError();
  }
}
