import { NextRequest } from "next/server";
import { apiResponse, apiServerError, requireAdminSection } from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { getTenantContracts, RentalError } from "@/modules/rental/service";
import { rentalErrorResponse } from "@/modules/rental/http";

/**
 * GET /api/rental/tenants/:id/contracts — all contracts for a tenant (MANAGER/SUPERADMIN)
 */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth();
    const denied = await requireAdminSection(session, "rental");
    if (denied) return denied;

    const { id } = await params;
    const contracts = await getTenantContracts(id, "delovoy");
    return apiResponse(contracts);
  } catch (error) {
    if (error instanceof RentalError) {
      return rentalErrorResponse(error);
    }
    return apiServerError();
  }
}
