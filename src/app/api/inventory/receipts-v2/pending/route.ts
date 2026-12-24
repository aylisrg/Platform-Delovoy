import { NextRequest } from "next/server";
import {
  apiResponse,
  apiUnauthorized,
  apiForbidden,
  apiServerError,
  apiValidationError,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { listPendingReceipts } from "@/modules/inventory/service-v2";
import { pendingReceiptsFilterSchema } from "@/modules/inventory/validation";

export async function GET(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user?.id) return apiUnauthorized();
    const { role } = session.user;
    const denied = await requireAdminSection(session, "inventory");
    if (denied) return denied;
    if (role !== "SUPERADMIN" && role !== "ADMIN") return apiForbidden();

    const { searchParams } = new URL(request.url);
    const parsed = pendingReceiptsFilterSchema.safeParse({
      moduleSlug: searchParams.get("moduleSlug") ?? undefined,
    });
    if (!parsed.success) return apiValidationError(parsed.error.issues[0].message);

    // Черновик без модуля — обычный случай: его тоже должен увидеть тот, кто подтверждает.
    const pending = await listPendingReceipts({ moduleSlug: parsed.data.moduleSlug });
    return apiResponse(pending);
  } catch {
    return apiServerError();
  }
}
