import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Контракт клиента и API: запросы идут в настоящие роуты и service.ts, подменена
 * только БД. Экран ждал `data.messages`, а роут отдавал массив — этого не ловили
 * ни типы, ни тесты по отдельности.
 */
const { db } = vi.hoisted(() => ({
  db: {
    chat: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn(), findMany: vi.fn() },
    chatMessage: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    chatParticipant: { findMany: vi.fn(), updateMany: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "me", role: "ADMIN", name: "Я" } }) }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => null }));
vi.mock("@/lib/logger", () => ({ logAudit: vi.fn() }));
vi.mock("@/lib/permissions", () => ({
  getUserAdminSections: async () => ["messenger", "tasks"],
  hasAdminSectionAccess: async () => true,
}));
vi.mock("@/modules/notifications/dispatch/dispatcher", () => ({ dispatch: vi.fn() }));

import * as chatsRoute from "@/app/api/messenger/chats/route";
import * as chatRoute from "@/app/api/messenger/chats/[chatId]/route";
import * as messagesRoute from "@/app/api/messenger/chats/[chatId]/messages/route";
import * as messageRoute from "@/app/api/messenger/chats/[chatId]/messages/[messageId]/route";
import * as participantsRoute from "@/app/api/messenger/chats/[chatId]/participants/route";
import * as searchRoute from "@/app/api/messenger/users/search/route";
import * as api from "../messenger-api";

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
const ROUTES: [RegExp, Record<string, unknown>][] = [
  [/^\/api\/messenger\/chats$/, chatsRoute],
  [/^\/api\/messenger\/chats\/([^/]+)$/, chatRoute],
  [/^\/api\/messenger\/chats\/([^/]+)\/messages$/, messagesRoute],
  [/^\/api\/messenger\/chats\/([^/]+)\/messages\/([^/]+)$/, messageRoute],
  [/^\/api\/messenger\/chats\/([^/]+)\/participants$/, participantsRoute],
  [/^\/api\/messenger\/users\/search$/, searchRoute],
];

const requested: string[] = [];

const AT = new Date("2026-12-01T10:00:00.000Z");
const message = (id: string, over: object = {}) => ({
  id,
  chatId: "c1",
  senderUserId: "client",
  body: "Привет",
  clientId: null,
  editedAt: null,
  deletedAt: null,
  createdAt: AT,
  sender: { id: "client", name: "Анна", image: null },
  receipts: [],
  ...over,
});
const participant = {
  userId: "client",
  role: "MEMBER",
  joinedAt: AT,
  leftAt: null,
  unreadCount: 0,
  mutedUntil: null,
  user: { name: "Анна", image: null },
};
const chat = {
  id: "c1",
  kind: "SUPPORT",
  title: null,
  createdByUserId: "client",
  lastMessageAt: AT,
  archivedAt: null,
  createdAt: AT,
  participants: [participant],
  messages: [message("m1")],
};

beforeEach(() => {
  vi.clearAllMocks();
  requested.length = 0;
  db.chat.findUnique.mockResolvedValue(chat);
  db.chat.findMany.mockResolvedValue([chat]);
  db.chatMessage.findMany.mockResolvedValue([message("m1")]);
  db.chatParticipant.findMany.mockResolvedValue([participant]);
  db.user.findMany.mockResolvedValue([{ id: "u2", name: "Борис", image: null }]);
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    requested.push(path);
    const req = new NextRequest(`http://localhost${path}`, init as never);
    for (const [pattern, route] of ROUTES) {
      const match = pattern.exec(req.nextUrl.pathname);
      if (match) {
        const handler = route[init.method ?? "GET"] as Handler;
        return handler(req, { params: Promise.resolve({ chatId: match[1], messageId: match[2] }) });
      }
    }
    throw new Error(`нет роута ${path}`);
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("ответы API читаются клиентом", () => {
  it("список чатов: последнее сообщение, участники, счётчик", async () => {
    const page = await api.fetchChats({ search: "Анна", hasUnread: true });
    expect(page.nextCursor).toBeNull();
    expect(page.chats).toHaveLength(1);
    expect(page.chats[0].lastMessage?.body).toBe("Привет");
    expect(page.chats[0].participants[0]).toMatchObject({ userId: "client", name: "Анна", role: "MEMBER" });
    expect(typeof page.chats[0].unreadCount).toBe("number");
    expect(api.getChatTitle(page.chats[0], "me")).toBe("Анна · Поддержка");
  });

  it("чат отдаёт имена участников для заголовка", async () => {
    expect(api.getChatTitle(await api.fetchChat("c1"), "me")).toBe("Анна · Поддержка");
  });

  it("страница сообщений: старые сверху, курсор — только у полной страницы", async () => {
    const short = await api.fetchMessages("c1");
    expect(short.messages[0]).toMatchObject({ id: "m1", senderName: "Анна", readByCount: 0 });
    expect(short.nextCursor).toBeNull();

    // БД отдаёт новые первыми и на одну запись больше лимита
    db.chatMessage.findMany.mockResolvedValue(
      Array.from({ length: api.MESSAGES_PAGE_SIZE + 1 }, (_, i) =>
        message(`m${100 - i}`, { createdAt: new Date(AT.getTime() - i * 1000) }),
      ),
    );
    const full = await api.fetchMessages("c1");
    expect(full.nextCursor).toBe(full.messages[0].createdAt);
    expect(full.messages.at(-1)?.id).toBe("m100");

    await api.fetchMessages("c1", full.nextCursor!);
    expect(db.chatMessage.findMany.mock.lastCall![0].where.createdAt.lt).toEqual(
      new Date(full.nextCursor!),
    );
  });

  it("повторная отправка с тем же clientId возвращает само сообщение", async () => {
    db.chatMessage.findUnique.mockResolvedValue(message("m9", { clientId: "k1", senderUserId: "me" }));
    db.chat.findUniqueOrThrow.mockResolvedValue({ id: "c1", lastMessageAt: AT });
    const sent = await api.postMessage("c1", "Привет", "k1");
    expect(sent).toMatchObject({ id: "m9", clientId: "k1", body: "Привет" });
  });

  it("правка возвращает само сообщение, участники — массив", async () => {
    db.chatMessage.findUnique.mockResolvedValue({
      ...message("m1", { senderUserId: "me", createdAt: new Date() }),
      chat,
    });
    db.chatMessage.update.mockResolvedValue(message("m1", { body: "новое", editedAt: AT }));
    expect(await api.patchMessage("c1", "m1", "новое")).toMatchObject({ id: "m1", body: "новое" });
    expect((await api.fetchParticipants("c1"))[0]).toMatchObject({ userId: "client", name: "Анна" });
  });

  it("поиск людей — массив без телефона и почты", async () => {
    expect(await api.searchUsers("Бор")).toEqual([{ id: "u2", name: "Борис", image: null }]);
    expect(requested.at(-1)).toContain("q=%D0%91%D0%BE%D1%80");
  });

  it("отказ сервера доходит до человека его словами и повтору не подлежит", async () => {
    db.chat.findUnique.mockResolvedValue({
      ...chat,
      kind: "DIRECT",
      participants: [{ ...participant, userId: "a" }, participant],
    });
    const err = await api.fetchMessages("c1").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(api.MessengerApiError);
    expect((err as api.MessengerApiError).retryable).toBe(false);
    expect(api.errorText(err)).toBe("Доступ запрещён");
  });
});

describe("ошибки без JSON", () => {
  it("HTML от nginx — сбой сервера, который можно повторить", async () => {
    vi.stubGlobal("fetch", async () => new Response("<html>502</html>", { status: 502 }));
    const err = await api.fetchMessages("c1").catch((e: unknown) => e);
    expect((err as api.MessengerApiError).retryable).toBe(true);
    expect(api.errorText(err)).toBe("Сервер временно недоступен");
    expect(api.errorText(new TypeError("Failed to fetch"))).toContain("Нет соединения");
  });
});
