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
import { resolveManagerTask } from "@/modules/rental/payments";
import { updateTaskSchema } from "@/modules/rental/validation";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    const denied = await requireAdminSection(session, "nedelovoy");
    if (denied) return denied;

    const userId = session!.user.id;
    const { id } = await params;
    const body = await request.json();
    const parsed = updateTaskSchema.safeParse(body);
    if (!parsed.success) return apiValidationError(parsed.error.issues[0].message);

    const result = await resolveManagerTask(id, parsed.data, userId, "nedelovoy");
    if (!result) return apiNotFound("Задача не найдена");
    if (!result.changed) return apiResponse(result.task); // already resolved

    await logAudit(userId, "manager_task.resolved", "ManagerTask", result.task.id, {
      status: result.task.status,
      resolution: result.task.resolution,
      markPaymentPaid: parsed.data.markPaymentPaid,
    });

    return apiResponse(result.task);
  } catch {
    return apiServerError();
  }
}
