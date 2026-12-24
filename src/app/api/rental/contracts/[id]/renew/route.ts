import { NextRequest } from "next/server";
import { apiResponse, apiValidationError, apiServerError, requireAdminSection } from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { logAudit } from "@/lib/logger";
import { renewContract, RentalError } from "@/modules/rental/service";
import { rentalErrorResponse } from "@/modules/rental/http";
import { renewContractSchema } from "@/modules/rental/validation";

/**
 * POST /api/rental/contracts/:id/renew — renew contract (MANAGER/SUPERADMIN)
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await auth();
    const denied = await requireAdminSection(session, "rental");
    if (denied) return denied;

    const { id } = await params;
    const body = await request.json();
    const parsed = renewContractSchema.safeParse(body);
    if (!parsed.success) {
      return apiValidationError(parsed.error.issues[0].message);
    }

    const contract = await renewContract(id, parsed.data, "delovoy");

    await logAudit(session!.user.id, "contract.renew", "RentalContract", id, parsed.data);

    return apiResponse(contract);
  } catch (error) {
    if (error instanceof RentalError) {
      return rentalErrorResponse(error);
    }
    return apiServerError();
  }
}
