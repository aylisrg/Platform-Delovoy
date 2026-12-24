import { NextRequest } from "next/server";
import { apiResponse, apiForbidden, apiServerError, requireAdminSection } from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { logAudit } from "@/lib/logger";
import { terminateContract, RentalError } from "@/modules/rental/service";
import { rentalErrorResponse } from "@/modules/rental/http";

/**
 * POST /api/nedelovoy/contracts/:id/terminate — terminate contract (SUPERADMIN с доступом к разделу)
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth();
    const denied = await requireAdminSection(session, "nedelovoy");
    if (denied) return denied;
    // Как и у Делового: расторжение необратимо, его делает только суперадмин.
    if (session!.user.role !== "SUPERADMIN") return apiForbidden();

    const { id } = await params;
    let reason: string | undefined;
    try {
      const body = await request.json();
      reason = body.reason;
    } catch {
      // No body is fine
    }

    const contract = await terminateContract(id, "nedelovoy", reason);

    await logAudit(session!.user.id, "contract.terminate", "RentalContract", id, { reason });

    return apiResponse(contract);
  } catch (error) {
    if (error instanceof RentalError) {
      return rentalErrorResponse(error);
    }
    return apiServerError();
  }
}
