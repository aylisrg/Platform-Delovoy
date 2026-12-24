import { NextRequest } from "next/server";
import {
  apiResponse,
  apiValidationError,
  apiServerError,
  apiNotFound,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { logAudit } from "@/lib/logger";
import { updateRentalPayment } from "@/modules/rental/payments";
import { updatePaymentSchema } from "@/modules/rental/validation";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    const denied = await requireAdminSection(session, "nedelovoy");
    if (denied) return denied;

    const { id } = await params;
    const body = await request.json();
    const parsed = updatePaymentSchema.safeParse(body);
    if (!parsed.success) return apiValidationError(parsed.error.issues[0].message);

    const userId = session!.user.id;
    const result = await updateRentalPayment(id, parsed.data, userId, "nedelovoy");
    if (!result) return apiNotFound("Платёж не найден");
    const { before, after } = result;

    await logAudit(userId, "rental_payment.updated", "RentalPayment", after.id, {
      before: {
        paidAt: before.paidAt,
        amount: before.amount.toString(),
      },
      after: {
        paidAt: after.paidAt,
        amount: after.amount.toString(),
      },
      reason: parsed.data.amountAdjustmentReason,
    });

    return apiResponse(after);
  } catch {
    return apiServerError();
  }
}
