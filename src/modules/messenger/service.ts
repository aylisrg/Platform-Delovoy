import { prisma } from "@/lib/db";
import { Prisma, type Chat, type ChatKind, type ChatMessage } from "@prisma/client";
import { getStaffChatKinds, isServiceChatKind, type ServiceChatKind } from "./access";
import { canStartDirect, listConnectedUserIds } from "./eligibility";
import type {
  EligibilityResult,
  ListChatsResult,
  ListMessagesResult,
  PublicChat,
  PublicMessage,
  PublicParticipant,
  SendMessageResult,
} from "./types";
import { broadcastToParticipant, broadcastToChat, broadcastToStaffChats } from "@/lib/user-events";
import { broadcastAdminEvent } from "@/lib/admin-events";
import { isOnline } from "@/lib/realtime/presence";
import { dispatch } from "@/modules/notifications/dispatch/dispatcher";

export { canStartDirect };
export type { EligibilityResult, ListChatsResult, ListMessagesResult, PublicChat, PublicMessage, SendMessageResult };

// ── helpers ─────────────────────────────────────────────────────────────────

function toPublicMessage(
  msg: ChatMessage & {
    sender: { id: string; name: string | null; image: string | null };
    receipts: { userId: string }[];
  },
): PublicMessage {
  return {
    id: msg.id,
    chatId: msg.chatId,
    senderUserId: msg.senderUserId,
    senderName: msg.sender.name,
    senderImage: msg.sender.image,
    body: msg.deletedAt ? "" : msg.body,
    clientId: msg.clientId,
    editedAt: msg.editedAt,
    deletedAt: msg.deletedAt,
    createdAt: msg.createdAt,
    readByCount: msg.receipts.length,
  };
}

function toPublicParticipant(
  p: {
    userId: string;
    role: "MEMBER" | "ADMIN";
    joinedAt: Date;
    leftAt: Date | null;
    unreadCount: number;
    mutedUntil: Date | null;
    user: { name: string | null; image: string | null };
  },
): PublicParticipant {
  return {
    userId: p.userId,
    name: p.user.name,
    image: p.user.image,
    role: p.role,
    joinedAt: p.joinedAt,
    leftAt: p.leftAt,
    unreadCount: p.unreadCount,
    mutedUntil: p.mutedUntil,
  };
}

const participantSelect = {
  userId: true,
  role: true,
  joinedAt: true,
  leftAt: true,
  unreadCount: true,
  mutedUntil: true,
  user: { select: { name: true, image: true } },
} satisfies Prisma.ChatParticipantSelect;

const messageWithSenderSelect = {
  id: true,
  chatId: true,
  senderUserId: true,
  body: true,
  clientId: true,
  editedAt: true,
  deletedAt: true,
  createdAt: true,
  sender: { select: { id: true, name: true, image: true } },
  receipts: { select: { userId: true } },
} satisfies Prisma.ChatMessageSelect;

// ── health ────────────────────────────────────────────────────────────────

export async function getHealthMetrics() {
  const [chatCount, messageCount] = await Promise.all([
    prisma.chat.count(),
    prisma.chatMessage.count({ where: { deletedAt: null } }),
  ]);
  return { chatCount, messageCount };
}

// ── chat creation ────────────────────────────────────────────────────────

export async function getOrCreateSupportChat(userId: string): Promise<PublicChat> {
  return _getOrCreateTopicChat(userId, "SUPPORT");
}

export async function getOrCreateTopicBookingsChat(userId: string): Promise<PublicChat> {
  return _getOrCreateTopicChat(userId, "TOPIC_BOOKINGS");
}

export async function getOrCreateTopicContractsChat(userId: string): Promise<PublicChat> {
  return _getOrCreateTopicChat(userId, "TOPIC_CONTRACTS");
}

async function _getOrCreateTopicChat(
  userId: string,
  kind: "SUPPORT" | "TOPIC_BOOKINGS" | "TOPIC_CONTRACTS",
): Promise<PublicChat> {
  // Find existing active (non-archived) chat of this kind for this user.
  const existing = await prisma.chat.findFirst({
    where: {
      kind,
      archivedAt: null,
      // role: сотрудник, ответивший в чужом обращении, — не его автор.
      participants: { some: { userId, leftAt: null, role: "MEMBER" } },
    },
    include: {
      participants: { where: { leftAt: null }, select: participantSelect },
    },
  });

  if (existing) return _toPublicChat(existing);

  // Create new chat + participant in transaction.
  const chat = await prisma.$transaction(async (tx) => {
    const c = await tx.chat.create({
      data: {
        kind,
        createdByUserId: userId,
        participants: {
          create: { userId, role: "MEMBER" },
        },
      },
      include: {
        participants: { where: { leftAt: null }, select: participantSelect },
      },
    });
    return c;
  });

  return _toPublicChat(chat);
}

export async function getOrCreateDirectChat(
  userIdA: string,
  userIdB: string,
): Promise<{ chat: PublicChat; created: boolean }> {
  // Find existing DIRECT chat between A and B.
  const existing = await prisma.chat.findFirst({
    where: {
      kind: "DIRECT",
      archivedAt: null,
      participants: { some: { userId: userIdA, leftAt: null } },
      AND: [{ participants: { some: { userId: userIdB, leftAt: null } } }],
    },
    include: {
      participants: { where: { leftAt: null }, select: participantSelect },
    },
  });

  if (existing) return { chat: _toPublicChat(existing), created: false };

  const chat = await prisma.chat.create({
    data: {
      kind: "DIRECT",
      createdByUserId: userIdA,
      participants: {
        create: [
          { userId: userIdA, role: "MEMBER" },
          { userId: userIdB, role: "MEMBER" },
        ],
      },
    },
    include: {
      participants: { where: { leftAt: null }, select: participantSelect },
    },
  });

  return { chat: _toPublicChat(chat), created: true };
}

export async function createGroupChat(
  createdByUserId: string,
  title: string,
  participantUserIds: string[],
): Promise<PublicChat> {
  const allParticipants = [
    ...new Set([createdByUserId, ...participantUserIds]),
  ];
  const chat = await prisma.chat.create({
    data: {
      kind: "GROUP",
      title,
      createdByUserId,
      participants: {
        create: allParticipants.map((uid) => ({
          userId: uid,
          role: uid === createdByUserId ? ("ADMIN" as const) : ("MEMBER" as const),
        })),
      },
    },
    include: {
      participants: { where: { leftAt: null }, select: participantSelect },
    },
  });
  return _toPublicChat(chat);
}

// ── participant management ────────────────────────────────────────────────

export async function addParticipant(
  chatId: string,
  userId: string,
  role: "MEMBER" | "ADMIN" = "MEMBER",
): Promise<void> {
  await prisma.chatParticipant.upsert({
    where: { chatId_userId: { chatId, userId } },
    create: { chatId, userId, role },
    update: { leftAt: null, role },
  });
}

export async function removeParticipant(
  chatId: string,
  userId: string,
): Promise<void> {
  await prisma.chatParticipant.updateMany({
    where: { chatId, userId, leftAt: null },
    data: { leftAt: new Date() },
  });
}

export async function leaveChat(chatId: string, userId: string): Promise<void> {
  await removeParticipant(chatId, userId);
}

// ── listing ───────────────────────────────────────────────────────────────

const SERVICE_KINDS: ServiceChatKind[] = ["SUPPORT", "TOPIC_BOOKINGS", "TOPIC_CONTRACTS"];

/** То же правило, что isChatVisible, но условием для выборки списка. */
function visibleChatsWhere(userId: string, staffKinds: ServiceChatKind[]): Prisma.ChatWhereInput {
  return {
    OR: [
      { participants: { some: { userId, leftAt: null, role: "MEMBER" } } },
      { kind: { notIn: SERVICE_KINDS }, participants: { some: { userId, leftAt: null } } },
      ...(staffKinds.length > 0 ? [{ kind: { in: staffKinds } }] : []),
    ],
  };
}

function searchChatsWhere(search: string): Prisma.ChatWhereInput {
  const contains = { contains: search, mode: "insensitive" as const };
  return {
    OR: [
      { title: contains },
      { participants: { some: { leftAt: null, user: { name: contains } } } },
    ],
  };
}

/** Непрочитанное своё либо обращение, на которое этот сотрудник ещё не отвечал. */
function unreadChatsWhere(userId: string): Prisma.ChatWhereInput {
  return {
    OR: [
      { participants: { some: { userId, leftAt: null, unreadCount: { gt: 0 } } } },
      { participants: { none: { userId, leftAt: null } } },
    ],
  };
}

type ChatFilters = { search?: string; cursor?: string; kind?: ChatKind };

function chatFiltersWhere(opts: ChatFilters): Prisma.ChatWhereInput[] {
  return [
    ...(opts.kind ? [{ kind: opts.kind }] : []),
    ...(opts.search ? [searchChatsWhere(opts.search)] : []),
    ...(opts.cursor ? [{ lastMessageAt: { lt: new Date(opts.cursor) } }] : []),
  ];
}

const chatListInclude = {
  participants: {
    where: { leftAt: null },
    select: participantSelect,
  },
  messages: {
    orderBy: { createdAt: "desc" },
    take: 1,
    select: messageWithSenderSelect,
  },
} satisfies Prisma.ChatInclude;

// Postgres при DESC ставит NULL первыми: пустой чат висел бы над перепиской, а
// его null-курсор обрывал бы подгрузку следующих страниц.
const newestFirst = { lastMessageAt: { sort: "desc", nulls: "last" } } satisfies Prisma.ChatOrderByWithRelationInput;

function nextChatCursor(chats: { lastMessageAt: Date | null }[], hasMore: boolean): string | null {
  return hasMore ? (chats[chats.length - 1]?.lastMessageAt?.toISOString() ?? null) : null;
}

export async function listChatsForUser(
  userId: string,
  opts: ChatFilters & { hasUnread?: boolean; staffKinds?: ServiceChatKind[] } = {},
): Promise<ListChatsResult> {
  const limit = 30;
  const chats = await prisma.chat.findMany({
    where: {
      archivedAt: null,
      AND: [
        visibleChatsWhere(userId, opts.staffKinds ?? []),
        ...(opts.hasUnread ? [unreadChatsWhere(userId)] : []),
        ...chatFiltersWhere(opts),
      ],
    },
    orderBy: newestFirst,
    take: limit + 1,
    include: chatListInclude,
  });

  const hasMore = chats.length > limit;
  if (hasMore) chats.pop();

  const publicChats: PublicChat[] = chats.map((c) => {
    const myParticipant = c.participants.find((p) => p.userId === userId);
    const last = c.messages[0];
    // Сотрудник ещё не участник обращения, и счётчика у него нет: помечаем
    // чат, пока последним писал клиент, иначе новое обращение не отличить.
    const waitsForStaff = c.participants.some(
      (p) => p.userId === last?.senderUserId && p.role === "MEMBER",
    );
    return {
      ..._toPublicChat(c),
      unreadCount: myParticipant?.unreadCount ?? (waitsForStaff ? 1 : 0),
      lastMessage: last ? toPublicMessage(last) : null,
    };
  });

  return { chats: publicChats, nextCursor: nextChatCursor(chats, hasMore) };
}

export async function listChatsForAdmin(
  opts: ChatFilters & {
    hasUnread?: boolean;
    userId?: string;
    /** Чьими глазами смотрим; без него — все чаты (только для суперадмина). */
    viewer?: { userId: string; staffKinds: ServiceChatKind[] };
  } = {},
): Promise<ListChatsResult> {
  const limit = 50;
  const chats = await prisma.chat.findMany({
    where: {
      AND: [
        ...(opts.viewer ? [visibleChatsWhere(opts.viewer.userId, opts.viewer.staffKinds)] : []),
        ...(opts.userId ? [{ participants: { some: { userId: opts.userId, leftAt: null } } }] : []),
        ...(opts.hasUnread ? [{ participants: { some: { unreadCount: { gt: 0 } } } }] : []),
        ...chatFiltersWhere(opts),
      ],
    },
    orderBy: newestFirst,
    take: limit + 1,
    include: chatListInclude,
  });

  const hasMore = chats.length > limit;
  if (hasMore) chats.pop();

  return {
    chats: chats.map((c) => ({
      ..._toPublicChat(c),
      unreadCount: c.participants.reduce((sum, p) => sum + p.unreadCount, 0),
      lastMessage: c.messages[0] ? toPublicMessage(c.messages[0]) : null,
    })),
    nextCursor: nextChatCursor(chats, hasMore),
  };
}

// ── messages ──────────────────────────────────────────────────────────────

type SendMessageInput = {
  chatId: string;
  senderUserId: string;
  body: string;
  clientId?: string;
  senderIsAdmin?: boolean;
};

export async function sendMessage(opts: SendMessageInput): Promise<SendMessageResult> {
  const { chatId, senderUserId, clientId } = opts;

  // Idempotency: return existing message if clientId already used in this chat.
  const existing = clientId ? await findSentMessage(chatId, clientId) : null;
  if (existing) return existing;

  const result = await createMessage(opts).catch(async (err: unknown) => {
    // Повтор из outbox пришёл одновременно с оригиналом: сообщение уже есть.
    const duplicate =
      clientId && err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
        ? await findSentMessage(chatId, clientId)
        : null;
    if (!duplicate) throw err;
    return { ...duplicate, duplicate: true };
  });
  if ("duplicate" in result) return { message: result.message, chat: result.chat };

  // Fan-out realtime events + push to offline recipients (fire-and-forget).
  _fanOut(chatId, result.message, senderUserId).catch(() => {});

  return result;
}

async function findSentMessage(chatId: string, clientId: string): Promise<SendMessageResult | null> {
  const message = await prisma.chatMessage.findUnique({
    where: { chatId_clientId: { chatId, clientId } },
    select: messageWithSenderSelect,
  });
  if (!message) return null;
  const chat = await prisma.chat.findUniqueOrThrow({
    where: { id: chatId },
    select: { id: true, lastMessageAt: true },
  });
  return { message: toPublicMessage(message), chat };
}

async function createMessage(opts: SendMessageInput): Promise<SendMessageResult> {
  const { chatId, senderUserId, body, clientId, senderIsAdmin } = opts;
  return prisma.$transaction(async (tx) => {
    // Create message.
    const msg = await tx.chatMessage.create({
      data: {
        chatId,
        senderUserId,
        body: body.trim(),
        clientId: clientId ?? null,
      },
      select: messageWithSenderSelect,
    });

    // Update chat.lastMessageAt.
    const updatedChat = await tx.chat.update({
      where: { id: chatId },
      data: { lastMessageAt: msg.createdAt },
      select: { id: true, lastMessageAt: true, kind: true },
    });

    // Bump unreadCount for all other active participants.
    await tx.chatParticipant.updateMany({
      where: {
        chatId,
        userId: { not: senderUserId },
        leftAt: null,
      },
      data: { unreadCount: { increment: 1 } },
    });

    // Auto-add admin as participant in SUPPORT/TOPIC chats on first admin reply.
    if (senderIsAdmin && (updatedChat.kind === "SUPPORT" || updatedChat.kind === "TOPIC_BOOKINGS" || updatedChat.kind === "TOPIC_CONTRACTS")) {
      await tx.chatParticipant.upsert({
        where: { chatId_userId: { chatId, userId: senderUserId } },
        create: { chatId, userId: senderUserId, role: "ADMIN" },
        update: { leftAt: null },
      });
    }

    return { message: toPublicMessage(msg), chat: { id: updatedChat.id, lastMessageAt: updatedChat.lastMessageAt } };
  });
}

export async function listMessages(
  chatId: string,
  opts: { cursor?: string; limit?: number } = {},
): Promise<ListMessagesResult> {
  const limit = Math.min(opts.limit ?? 50, 100);

  const messages = await prisma.chatMessage.findMany({
    where: {
      chatId,
      ...(opts.cursor ? { createdAt: { lt: new Date(opts.cursor) } } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    select: messageWithSenderSelect,
  });

  const hasMore = messages.length > limit;
  if (hasMore) messages.pop();

  // Return oldest-first for UI rendering.
  messages.reverse();

  return {
    messages: messages.map(toPublicMessage),
    nextCursor: hasMore && messages[0]?.createdAt
      ? messages[0].createdAt.toISOString()
      : null,
  };
}

export async function editMessage(
  chatId: string,
  messageId: string,
  body: string,
): Promise<PublicMessage> {
  const msg = await prisma.chatMessage.update({
    where: { id: messageId, chatId },
    data: { body: body.trim(), editedAt: new Date() },
    select: messageWithSenderSelect,
  });
  const message = toPublicMessage(msg);
  broadcastToChat(chatId, { type: "message.edited", chatId, message });
  return message;
}

export async function softDeleteMessage(chatId: string, messageId: string): Promise<void> {
  await prisma.chatMessage.update({
    where: { id: messageId, chatId },
    data: { deletedAt: new Date() },
  });
  broadcastToChat(chatId, { type: "message.deleted", chatId, messageId });
}

// ── read receipts ─────────────────────────────────────────────────────────

export async function markRead(
  chatId: string,
  userId: string,
  upToMessageId: string,
): Promise<void> {
  // Find the target message's createdAt to batch-receipt all messages up to it.
  const upTo = await prisma.chatMessage.findUnique({
    where: { id: upToMessageId },
    select: { createdAt: true },
  });
  if (!upTo) return;

  // Find messages sent by others that haven't been receipted yet.
  const unread = await prisma.chatMessage.findMany({
    where: {
      chatId,
      senderUserId: { not: userId },
      createdAt: { lte: upTo.createdAt },
      deletedAt: null,
      receipts: { none: { userId } },
    },
    select: { id: true },
  });

  if (unread.length > 0) {
    await prisma.chatMessageReceipt.createMany({
      data: unread.map((m) => ({ messageId: m.id, userId })),
      skipDuplicates: true,
    });
  }

  // Reset unread counter and update lastReadMessageId.
  await prisma.chatParticipant.updateMany({
    where: { chatId, userId },
    data: { unreadCount: 0, lastReadMessageId: upToMessageId },
  });
}

// ── participant list ───────────────────────────────────────────────────────

export async function getParticipants(chatId: string): Promise<PublicParticipant[]> {
  const participants = await prisma.chatParticipant.findMany({
    where: { chatId, leftAt: null },
    select: participantSelect,
  });
  return participants.map(toPublicParticipant);
}

// ── user search ────────────────────────────────────────────────────────────

export async function searchUsers(
  q: string,
  limit: number,
  forUserId: string,
  isStaff: boolean,
): Promise<{ id: string; name: string | null; image: string | null }[]> {
  const contains = { contains: q, mode: "insensitive" as const };
  const select = { id: true, name: true, image: true };

  if (isStaff) {
    return prisma.user.findMany({
      where: {
        id: { not: forUserId },
        OR: [{ name: contains }, { email: contains }, { phone: contains }],
      },
      take: limit,
      select,
    });
  }

  // Гость ищет только среди своих связей и только по имени: поиск по куску
  // чужого email позволял бы угадывать контакты.
  const connected = await listConnectedUserIds(forUserId);
  if (connected.length === 0) return [];
  return prisma.user.findMany({
    where: { id: { in: connected, not: forUserId }, name: contains },
    take: limit,
    select,
  });
}

// ── internal helpers ───────────────────────────────────────────────────────

// ── realtime fan-out + push ───────────────────────────────────────────────

async function _fanOut(
  chatId: string,
  message: PublicMessage,
  senderUserId: string,
): Promise<void> {
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: {
      participants: {
        where: { leftAt: null },
        select: { userId: true, role: true, mutedUntil: true },
      },
    },
  });
  if (!chat) return;

  const realtimeEvent = { type: "message.created", chatId, message };
  const serviceKind = isServiceChatKind(chat.kind) ? chat.kind : null;

  // Отправителю тоже: другие его вкладки и список чатов узнают о сообщении.
  for (const participant of chat.participants) {
    // Сотрудники получают обращения по каналу раздела (ниже), а не лично:
    // снятый раздел должен отключать и уже отвечавших.
    if (serviceKind && participant.role === "ADMIN") continue;
    broadcastToParticipant(participant.userId, realtimeEvent);
  }

  if (serviceKind) {
    broadcastToStaffChats(serviceKind, realtimeEvent);

    // Колокольчик админки — ровно один раз и вне цикла по получателям: в новом
    // обращении других участников ещё нет. Текст не кладём: колокольчик видят
    // все с разделом «Мессенджер», а обращение — только сотрудники его темы.
    const sender = chat.participants.find((p) => p.userId === senderUserId);
    if (sender?.role === "MEMBER") {
      broadcastAdminEvent({
        id: message.id,
        type: "messenger.message.created",
        moduleSlug: "messenger",
        entityId: chatId,
        title: `Сообщение от ${message.senderName ?? "пользователя"}`,
        body: "Откройте «Мессенджер», чтобы прочитать и ответить",
        timestamp: message.createdAt.toISOString(),
      });
    }
  }

  // Push to offline recipients (skip if muted).
  const now = new Date();
  for (const recipient of chat.participants) {
    if (recipient.userId === senderUserId) continue;
    if (recipient.mutedUntil && recipient.mutedUntil > now) continue;
    if (await isOnline(recipient.userId)) continue;
    // Сотрудник когда-то отвечал, но раздел с него уже сняли.
    if (serviceKind && recipient.role === "ADMIN") {
      const kinds = await getStaffChatKinds(recipient.userId);
      if (!kinds.includes(serviceKind)) continue;
    }

    const url = recipient.role === "ADMIN"
      ? `/admin/messenger/${chatId}`
      : `/webapp/messenger/${chatId}`;

    await dispatch({
      userId: recipient.userId,
      eventType: "messenger.message.received",
      entityType: "chat",
      entityId: chatId,
      payload: {
        title: message.senderName ?? "Новое сообщение",
        body: message.deletedAt ? "(сообщение удалено)" : message.body.slice(0, 200),
        actions: [{ label: "Открыть", url }],
        metadata: { url, tag: `chat-${chatId}`, icon: "/icons/webapp-192.png" },
      },
    }).catch(() => {});
  }
}

// ── chat-level realtime (typing, read) ───────────────────────────────────

export function publishTyping(chatId: string, userId: string, userName: string | null): void {
  broadcastToChat(chatId, { type: "typing", chatId, userId, userName });
}

export function publishRead(chatId: string, userId: string, upToMessageId: string): void {
  broadcastToChat(chatId, { type: "read", chatId, userId, upToMessageId });
}

function _toPublicChat(
  chat: Chat & {
    participants: {
      userId: string;
      role: "MEMBER" | "ADMIN";
      joinedAt: Date;
      leftAt: Date | null;
      unreadCount: number;
      mutedUntil: Date | null;
      user: { name: string | null; image: string | null };
    }[];
  },
  lastMessage?: PublicMessage | null,
): PublicChat {
  return {
    id: chat.id,
    kind: chat.kind,
    title: chat.title,
    createdByUserId: chat.createdByUserId,
    lastMessageAt: chat.lastMessageAt,
    archivedAt: chat.archivedAt,
    createdAt: chat.createdAt,
    unreadCount: 0,
    participants: chat.participants.map(toPublicParticipant),
    lastMessage: lastMessage ?? null,
  };
}
