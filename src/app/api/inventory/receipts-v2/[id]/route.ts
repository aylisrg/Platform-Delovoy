import { NextRequest } from "next/server";
import {
  apiResponse,
  apiError,
  apiUnauthorized,
  apiForbidden,
  apiServerError,
  apiNotFound,
  apiValidationError,
  requireAdminSection,
} from "@/lib/api-response";
import { auth } from "@/lib/auth";
import { logAudit, logEvent } from "@/lib/logger";
import { authorizeSuperadminDeletion, logDeletion } from "@/lib/deletion";
import {
  getReceipt,
  editDraftReceipt,
  confirmReceipt,
  correctReceipt,
  deleteStockReceipt,
  InventoryError,
} from "@/modules/inventory/service-v2";
import { editReceiptSchema } from "@/modules/inventory/validation";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user) return apiUnauthorized();
    const { role } = session.user;
    const denied = await requireAdminSection(session, "inventory");
    if (denied) return denied;

    const { id } = await params;
    const receipt = await getReceipt(id);

    // MANAGER can only see their own receipts
    if (role === "MANAGER" && receipt.performedById !== session.user.id) {
      return apiForbidden();
    }

    return apiResponse(receipt);
  } catch (error) {
    if (error instanceof InventoryError && error.code === "RECEIPT_NOT_FOUND") {
      return apiNotFound(error.message);
    }
    return apiServerError();
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const session = await auth();
    if (!session?.user?.id) return apiUnauthorized();
    const { role } = session.user;
    const denied = await requireAdminSection(session, "inventory");
    if (denied) return denied;

    const { id } = await params;

    const body = await request.json();
    const parsed = editReceiptSchema.safeParse(body);
    if (!parsed.success) return apiValidationError(parsed.error.issues[0].message);

    const receipt = await getReceipt(id).catch(() => null);
    if (!receipt) return apiNotFound("Приход не найден");

    // Правят приход ADMIN и SUPERADMIN, MANAGER только смотрит свой.
    if (role === "MANAGER") return apiForbidden();

    const { items, correctionReason, ...header } = parsed.data;

    // confirmedAt = товар уже на складе: меняем только коррекцией, в том числе
    // когда о проблеме сообщили после подтверждения (статус PROBLEM).
    if (receipt.confirmedAt) {
      if (!items) {
        return apiError("ITEMS_REQUIRED", "Список позиций обязателен для коррекции подтверждённого прихода");
      }

      const result = await correctReceipt(id, { ...header, items, correctionReason }, session.user.id);

      await logAudit(session.user.id, "inventory.receipt.correct", "StockReceipt", id, {
        correctionId: result.correctionId,
        reason: correctionReason,
        header,
      });

      return apiResponse(result);
    } else {
      const result = await editDraftReceipt(id, { ...header, items }, session.user.id);

      await logAudit(session.user.id, "inventory.receipt.edit", "StockReceipt", id, {
        updatedFields: Object.keys(parsed.data).filter((k) => parsed.data[k as keyof typeof parsed.data] !== undefined),
      });

      // Auto-confirm for ADMIN/SUPERADMIN after editing a DRAFT receipt so stock
      // updates immediately — consistent with the POST (create) handler behaviour.
      try {
        const confirmed = await confirmReceipt(id, session.user.id);
        await logAudit(session.user.id, "inventory.receipt.confirm", "StockReceipt", id, {
          batchIds: confirmed.batchIds,
          autoConfirmed: true,
        });
        return apiResponse({ ...result, status: confirmed.status, autoConfirmed: true });
      } catch (err) {
        if (err instanceof InventoryError) {
          return apiResponse({ ...result, autoConfirmed: false, confirmError: err.message });
        }
        throw err;
      }
    }
  } catch (error) {
    if (error instanceof InventoryError) {
      if (error.code === "RECEIPT_NOT_FOUND") return apiNotFound(error.message);
      return apiError(error.code, error.message);
    }
    return apiServerError();
  }
}

/**
 * DELETE /api/inventory/receipts-v2/:id — hard delete a stock receipt (SUPERADMIN only)
 * Body: { password: string, reason?: string }
 *
 * Единственный HARD delete в системе: StockReceipt не имеет `deletedAt`,
 * StockMovement ссылается через строковый `referenceId` (без FK). Поэтому
 * в DeletionLog кладём полный снапшот (шапка + items + corrections) чтобы
 * при необходимости восстановить данные.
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
    const { receipt, items, corrections } = await deleteStockReceipt(id, authz.actor.id);

    await logDeletion(authz, {
      entity: "StockReceipt",
      entityId: id,
      entityLabel: `Склад · приход ${receipt.invoiceNumber ?? id.slice(0, 8)} (${receipt.status})`,
      moduleSlug: receipt.moduleSlug ?? "inventory",
      deletionType: "HARD",
      snapshot: { receipt, items, corrections },
    });

    return apiResponse({ receiptId: id, deleted: true });
  } catch (error) {
    if (error instanceof InventoryError && error.code === "RECEIPT_NOT_FOUND") {
      return apiNotFound(error.message);
    }
    console.error("[DELETE receipt] Unexpected error:", error);
    void logEvent("ERROR", "inventory.receipt.delete", "Ошибка при удалении прихода", {
      error: error instanceof Error ? error.message : String(error),
      stack: error instanceof Error ? error.stack : undefined,
    });
    return apiServerError();
  }
}
