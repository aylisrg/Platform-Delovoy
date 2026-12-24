import { type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { apiForbidden, apiError, apiResponse, apiUnauthorized } from "@/lib/api-response";
import { hasAdminSectionAccess } from "@/lib/permissions";
import { getStaffChatKinds } from "@/modules/messenger/access";
import { listChatsForAdmin } from "@/modules/messenger/service";
import { listAdminChatsQuerySchema } from "@/modules/messenger/validation";

export async function GET(request: NextRequest) {
  const session = await auth();
  if (!session?.user) return apiUnauthorized();
  if (!(await hasAdminSectionAccess(session.user.id, "messenger"))) return apiForbidden();

  const query = listAdminChatsQuerySchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  );
  if (!query.success) return apiError("VALIDATION_ERROR", query.error.message, 422);

  // Чужие личные переписки и обращения не своих разделов видит только суперадмин.
  const viewer =
    session.user.role === "SUPERADMIN"
      ? undefined
      : { userId: session.user.id, staffKinds: await getStaffChatKinds(session.user.id) };
  const result = await listChatsForAdmin({ ...query.data, viewer });
  return apiResponse(result.chats, { limit: 50 });
}
