import type { Chat, ChatKind, ChatParticipant } from "@prisma/client";
import type { SessionUser } from "@/lib/permissions";
import { getUserAdminSections } from "@/lib/permissions";

/** Чаты клиента с парком: сотрудник видит их по разделу, а не по участию. */
export type ServiceChatKind = Extract<ChatKind, "SUPPORT" | "TOPIC_BOOKINGS" | "TOPIC_CONTRACTS">;

// Раздел, без которого обращения этого типа сотруднику не показываем. Проверяем
// AdminPermission, а не ModuleAssignment: доступ сотрудникам выдают разделами.
const SERVICE_CHAT_SECTIONS: Record<ServiceChatKind, readonly string[]> = {
  TOPIC_BOOKINGS: ["gazebos", "ps-park"],
  TOPIC_CONTRACTS: ["rental", "nedelovoy", "clients"],
  SUPPORT: ["tasks", "cafe"],
};

export function isServiceChatKind(kind: ChatKind): kind is ServiceChatKind {
  return kind in SERVICE_CHAT_SECTIONS;
}

export function isAdminRole(role: string): boolean {
  return role === "SUPERADMIN" || role === "ADMIN";
}

/** Виды обращений, доступные сотруднику по его текущим разделам (из БД, не из JWT). */
export async function getStaffChatKinds(userId: string): Promise<ServiceChatKind[]> {
  const sections = await getUserAdminSections(userId);
  if (!sections.includes("messenger")) return [];
  return (Object.keys(SERVICE_CHAT_SECTIONS) as ServiceChatKind[]).filter((kind) =>
    SERVICE_CHAT_SECTIONS[kind].some((section) => sections.includes(section)),
  );
}

type AccessChat = Pick<Chat, "kind"> & {
  participants: Pick<ChatParticipant, "userId" | "leftAt" | "role">[];
};

/** Поля участника, без которых доступ к чату не посчитать. */
export const accessParticipantSelect = { userId: true, leftAt: true, role: true } as const;

/** Само правило доступа — без обращений к БД, чтобы проверять чаты пачкой. */
export function isChatVisible(
  session: Pick<SessionUser, "id" | "role">,
  chat: AccessChat,
  staffKinds: readonly ServiceChatKind[],
): boolean {
  if (session.role === "SUPERADMIN") return true;

  const byRights = isServiceChatKind(chat.kind) && staffKinds.includes(chat.kind);
  const participant = chat.participants.find(
    (p) => p.userId === session.id && p.leftAt === null,
  );
  if (!participant) return byRights;

  // Роль ADMIN в обращении — это ответивший сотрудник: сам факт ответа не даёт
  // читать переписку после того, как раздел сняли.
  if (isServiceChatKind(chat.kind) && participant.role === "ADMIN") return byRights;
  return true;
}

export async function canAccessChat(session: SessionUser, chat: AccessChat): Promise<boolean> {
  // Гостю и участнику обычного чата разделы не нужны — лишний запрос не делаем.
  const needsSections =
    session.role !== "SUPERADMIN" && session.role !== "USER" && isServiceChatKind(chat.kind);
  const staffKinds = needsSections ? await getStaffChatKinds(session.id) : [];
  return isChatVisible(session, chat, staffKinds);
}

export function canCreateGroup(session: SessionUser): boolean {
  return isAdminRole(session.role);
}

export function canAddParticipantToChat(
  session: SessionUser,
  chat: Pick<Chat, "kind">,
  chatParticipantRole?: string,
): boolean {
  if (chat.kind === "DIRECT") return false;
  if (chat.kind === "SUPPORT" || chat.kind === "TOPIC_BOOKINGS" || chat.kind === "TOPIC_CONTRACTS") {
    // Only auto-add allowed; no manual participant management.
    return isAdminRole(session.role);
  }
  // GROUP: creator or group ADMIN (chatParticipantRole).
  if (chat.kind === "GROUP") {
    if (isAdminRole(session.role)) return true;
    if (chatParticipantRole === "ADMIN") return true;
  }
  return false;
}

/**
 * Архив скрывает чат у всех участников, поэтому группу убирает только её
 * администратор или администратор парка; свой личный чат или обращение — любой
 * участник (доступ к самому чату проверяет canAccessChat).
 */
export function canArchiveChat(
  session: Pick<SessionUser, "id" | "role">,
  chat: AccessChat,
): boolean {
  if (chat.kind !== "GROUP" || isAdminRole(session.role)) return true;
  return chat.participants.some(
    (p) => p.userId === session.id && p.leftAt === null && p.role === "ADMIN",
  );
}

export function canEditMessage(
  session: SessionUser,
  message: { senderUserId: string; createdAt: Date },
): boolean {
  if (message.senderUserId !== session.id) return false;
  const ageMs = Date.now() - message.createdAt.getTime();
  return ageMs < 15 * 60 * 1000; // 15 minutes
}

export function canDeleteMessage(
  session: SessionUser,
  message: { senderUserId: string },
): boolean {
  if (message.senderUserId === session.id) return true;
  return isAdminRole(session.role);
}
