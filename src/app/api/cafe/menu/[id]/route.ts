import { NextRequest } from "next/server";
import {
  apiResponse,
  apiNotFound,
  apiUnauthorized,
  apiValidationError,
  apiServerError,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { logAudit } from "@/lib/logger";
import { authorizeSuperadminDeletion, logDeletion } from "@/lib/deletion";
import { prisma } from "@/lib/db";
import { getMenuItem, updateMenuItem } from "@/modules/cafe/service";
import { updateMenuItemSchema } from "@/modules/cafe/validation";

/**
 * GET /api/cafe/menu/:id — get single menu item.
 * Скрытые и удалённые позиции видит только персонал секции cafe.
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const item = await getMenuItem(id);
    if (!item) return apiNotFound("Позиция меню не найдена");
    if (!item.isAvailable || item.deletedAt) {
      const denied = await requireAdminSection(await auth(), "cafe");
      if (denied) return apiNotFound("Позиция меню не найдена");
    }
    return apiResponse(item);
  } catch {
    return apiServerError();
  }
}

/**
 * PATCH /api/cafe/menu/:id — update menu item (персонал секции cafe)
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user?.id) return apiUnauthorized();
    const denied = await requireAdminSection(session, "cafe");
    if (denied) return denied;

    const { id } = await params;
    const body = await request.json();
    const parsed = updateMenuItemSchema.safeParse(body);
    if (!parsed.success) {
      return apiValidationError(parsed.error.issues[0].message);
    }

    const updated = await updateMenuItem(id, parsed.data);

    await logAudit(session.user.id, "menu_item.update", "MenuItem", id, parsed.data);

    return apiResponse(updated);
  } catch {
    return apiServerError();
  }
}

/**
 * DELETE /api/cafe/menu/:id — soft delete a menu item (SUPERADMIN only)
 * Body: { password: string, reason?: string }
 */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    const authz = await authorizeSuperadminDeletion(request, session);
    if (!authz.ok) return authz.response;

    const { id } = await params;
    const item = await getMenuItem(id);
    if (!item) return apiNotFound("Позиция меню не найдена");

    await prisma.menuItem.update({
      where: { id },
      data: { deletedAt: new Date(), isAvailable: false },
    });

    await logDeletion(authz, {
      entity: "MenuItem",
      entityId: id,
      entityLabel: `Кафе · ${item.name}`,
      moduleSlug: "cafe",
      snapshot: item,
    });
    return apiResponse({ id, deletedAt: new Date().toISOString() });
  } catch {
    return apiServerError();
  }
}
