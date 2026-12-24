import { type NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { apiForbidden, apiError, apiNotFound, apiResponse, apiUnauthorized } from "@/lib/api-response";
import { prisma } from "@/lib/db";
import { logAudit } from "@/lib/logger";
import { accessParticipantSelect, canAccessChat, canDeleteMessage, canEditMessage } from "@/modules/messenger/access";
import { editMessage, softDeleteMessage } from "@/modules/messenger/service";
import { editMessageSchema } from "@/modules/messenger/validation";

type Params = { params: Promise<{ chatId: string; messageId: string }> };

const messageSelect = {
  id: true,
  senderUserId: true,
  createdAt: true,
  deletedAt: true,
  chat: { select: { kind: true, participants: { select: accessParticipantSelect } } },
} as const;

export async function PATCH(request: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user) return apiUnauthorized();

  const { chatId, messageId } = await params;
  const msg = await prisma.chatMessage.findUnique({
    where: { id: messageId, chatId },
    select: messageSelect,
  });
  if (!msg || msg.deletedAt) return apiNotFound();

  if (!(await canAccessChat(session.user, msg.chat))) return apiForbidden();
  if (!canEditMessage(session.user, msg)) {
    return apiForbidden("Редактирование недоступно (только автор в течение 15 минут)");
  }

  const parsed = editMessageSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return apiError("VALIDATION_ERROR", parsed.error.message, 422);

  const updated = await editMessage(chatId, messageId, parsed.data.body);
  return apiResponse(updated);
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await auth();
  if (!session?.user) return apiUnauthorized();

  const { chatId, messageId } = await params;
  const msg = await prisma.chatMessage.findUnique({
    where: { id: messageId, chatId },
    select: messageSelect,
  });
  if (!msg || msg.deletedAt) return apiNotFound();

  if (!(await canAccessChat(session.user, msg.chat))) return apiForbidden();
  if (!canDeleteMessage(session.user, msg)) return apiForbidden();

  await softDeleteMessage(chatId, messageId);
  await logAudit(session.user.id, "CHAT_MESSAGE_DELETED", "ChatMessage", messageId, {
    chatId,
    ownMessage: msg.senderUserId === session.user.id,
  });
  return apiResponse({ deleted: true });
}
