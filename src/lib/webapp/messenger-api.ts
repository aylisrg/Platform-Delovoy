import type { PublicChat, PublicMessage, PublicParticipant } from "@/modules/messenger/types";

/**
 * Клиент API мессенджера. Типы выводятся из серверных, а не описываются
 * заново: раньше экран ждал `data.messages`, API отдавал массив, и чат падал
 * при открытии — проверка типов этого не видела.
 */
type Wire<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Wire<U>[]
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;

export type ChatDto = Wire<PublicChat>;
export type MessageDto = Wire<PublicMessage>;
export type ParticipantDto = Wire<PublicParticipant>;
export type FoundUser = { id: string; name: string | null; image: string | null };

export const MESSAGES_PAGE_SIZE = 50;

/** Сервер ответил отказом; message можно показывать человеку. */
export class MessengerApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "MessengerApiError";
  }

  /** Повтор без участия человека имеет смысл: лимит, сбой сервера, истёкший вход. */
  get retryable(): boolean {
    return this.status >= 500 || [401, 408, 429].includes(this.status);
  }
}

const STATUS_MESSAGES: Record<number, string> = {
  401: "Сессия истекла — войдите заново",
  // в ответе — технический разбор Zod, человеку он ничего не скажет
  422: "Не принято: проверьте введённое",
  429: "Слишком много запросов, подождите минуту",
};

type Envelope<T> =
  | { success: true; data: T }
  | { success: false; error: { code: string; message: string } };

async function request<T>(
  path: string,
  init: { method?: string; body?: unknown; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<T> {
  const res = await fetch(`/api/messenger${path}`, {
    method: init.method ?? "GET",
    credentials: "include",
    signal: init.signal,
    headers: {
      ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      ...init.headers,
    },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  // nginx при сбое отвечает HTML, поэтому тело может быть и не JSON.
  const json = (await res.json().catch(() => null)) as Envelope<T> | null;
  if (json?.success) return json.data;
  const message =
    STATUS_MESSAGES[res.status] ??
    (res.status < 500 && json ? json.error.message : "Сервер временно недоступен");
  throw new MessengerApiError(message, res.status);
}

/** Текст ошибки для экрана: отказ сервера — его словами, остальное — нет связи. */
export function errorText(err: unknown): string {
  return err instanceof MessengerApiError ? err.message : "Нет соединения, попробуйте ещё раз";
}

const chatPath = (chatId: string) => `/chats/${encodeURIComponent(chatId)}`;

export function fetchChats(
  params: { search?: string; kind?: string; cursor?: string; hasUnread?: boolean },
  signal?: AbortSignal,
): Promise<{ chats: ChatDto[]; nextCursor: string | null }> {
  const query = new URLSearchParams();
  if (params.search) query.set("search", params.search);
  if (params.kind) query.set("kind", params.kind);
  if (params.cursor) query.set("cursor", params.cursor);
  if (params.hasUnread) query.set("hasUnread", "true");
  return request(`/chats?${query}`, { signal });
}

export function fetchChat(
  chatId: string,
): Promise<Pick<ChatDto, "id" | "kind" | "title"> & { participants: ParticipantDto[] }> {
  return request(chatPath(chatId));
}

/** Страница сообщений, старые сверху. Курсор — дата самого старого из них. */
export async function fetchMessages(
  chatId: string,
  cursor?: string,
): Promise<{ messages: MessageDto[]; nextCursor: string | null }> {
  const query = new URLSearchParams({ limit: String(MESSAGES_PAGE_SIZE) });
  if (cursor) query.set("cursor", cursor);
  const messages = await request<MessageDto[]>(`${chatPath(chatId)}/messages?${query}`);
  return {
    messages,
    nextCursor: messages.length === MESSAGES_PAGE_SIZE ? messages[0].createdAt : null,
  };
}

export async function postMessage(chatId: string, body: string, clientId: string): Promise<MessageDto> {
  const { message } = await request<{ message: MessageDto }>(`${chatPath(chatId)}/messages`, {
    method: "POST",
    headers: { "Idempotency-Key": clientId },
    body: { body, clientId },
  });
  return message;
}

export function patchMessage(chatId: string, messageId: string, body: string): Promise<MessageDto> {
  return request(`${chatPath(chatId)}/messages/${messageId}`, { method: "PATCH", body: { body } });
}

export function deleteMessage(chatId: string, messageId: string): Promise<{ deleted: true }> {
  return request(`${chatPath(chatId)}/messages/${messageId}`, { method: "DELETE" });
}

export function postRead(chatId: string, upToMessageId: string): Promise<{ ok: true }> {
  return request(`${chatPath(chatId)}/read`, { method: "POST", body: { upToMessageId } });
}

export function postTyping(chatId: string): Promise<{ ok: true }> {
  return request(`${chatPath(chatId)}/typing`, { method: "POST" });
}

export function fetchParticipants(chatId: string): Promise<ParticipantDto[]> {
  return request(`${chatPath(chatId)}/participants`);
}

export function addParticipant(chatId: string, userId: string): Promise<ParticipantDto[]> {
  return request(`${chatPath(chatId)}/participants`, { method: "POST", body: { userId } });
}

export function removeParticipant(chatId: string, userId: string): Promise<{ removed: true }> {
  return request(`${chatPath(chatId)}/participants/${userId}`, { method: "DELETE" });
}

export function searchUsers(q: string, signal?: AbortSignal): Promise<FoundUser[]> {
  return request(`/users/search?${new URLSearchParams({ q, limit: "10" })}`, { signal });
}

export function createChat(
  input:
    | { kind: "SUPPORT" }
    | { kind: "DIRECT"; otherUserId: string }
    | { kind: "GROUP"; title: string; participantUserIds: string[] },
): Promise<ChatDto> {
  return request("/chats", { method: "POST", body: input });
}

const SERVICE_CHAT_TITLES: Partial<Record<ChatDto["kind"], string>> = {
  SUPPORT: "Поддержка",
  TOPIC_BOOKINGS: "Бронирования",
  TOPIC_CONTRACTS: "Договоры",
};

/** Название чата глазами текущего пользователя. */
export function getChatTitle(
  chat: Pick<ChatDto, "kind" | "title"> & {
    participants: Pick<ParticipantDto, "userId" | "name" | "role">[];
  },
  currentUserId: string,
): string {
  const topic = SERVICE_CHAT_TITLES[chat.kind];
  if (topic) {
    // Сотруднику все обращения — «Поддержка», различить их можно только по клиенту.
    const client = chat.participants.find((p) => p.role === "MEMBER");
    if (!client || client.userId === currentUserId) return topic;
    return `${client.name ?? "Клиент"} · ${topic}`;
  }
  if (chat.kind === "DIRECT") {
    const other = chat.participants.find((p) => p.userId !== currentUserId);
    return other?.name ?? chat.title ?? "Личный чат";
  }
  return chat.title ?? "Группа";
}
