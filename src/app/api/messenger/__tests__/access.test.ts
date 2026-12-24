import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";

/** Доступ к чатам на уровне роутов: реальные access.ts и service.ts, мок только БД. */
const { db, session, sections, audit } = vi.hoisted(() => ({
  db: {
    chat: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    chatMessage: { findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn() },
    chatParticipant: { findMany: vi.fn(), upsert: vi.fn(), updateMany: vi.fn() },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
  },
  session: { current: null as { user: { id: string; role: string } } | null },
  sections: { current: [] as string[] },
  audit: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/auth", () => ({ auth: async () => session.current }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => null }));
vi.mock("@/lib/logger", () => ({ logAudit: audit }));
vi.mock("@/lib/permissions", () => ({
  getUserAdminSections: async () => sections.current,
  hasAdminSectionAccess: async (_id: string, section: string) => sections.current.includes(section),
}));
vi.mock("@/modules/notifications/dispatch/dispatcher", () => ({ dispatch: vi.fn() }));

import * as adminList from "@/app/api/admin/messenger/chats/route";
import * as adminChat from "@/app/api/admin/messenger/chats/[chatId]/route";
import * as chatRoute from "@/app/api/messenger/chats/[chatId]/route";
import * as participants from "@/app/api/messenger/chats/[chatId]/participants/route";
import * as messageRoute from "@/app/api/messenger/chats/[chatId]/messages/[messageId]/route";
import * as messages from "@/app/api/messenger/chats/[chatId]/messages/route";
import * as search from "@/app/api/messenger/users/search/route";

const req = (path: string, init?: { method: string; body?: unknown }) =>
  new NextRequest(`http://localhost${path}`, {
    method: init?.method ?? "GET",
    ...(init?.body ? { body: JSON.stringify(init.body) } : {}),
  });
const as = (id: string, role: string, granted: string[] = []) => {
  session.current = { user: { id, role } };
  sections.current = granted;
};
const chatParams = { params: Promise.resolve({ chatId: "c1" }) };
const messageParams = { params: Promise.resolve({ chatId: "c1", messageId: "m1" }) };
const member = (userId: string, role = "MEMBER", leftAt: Date | null = null) => ({ userId, role, leftAt });

const DIRECT = { id: "c1", kind: "DIRECT", participants: [member("a"), member("b")] };
const SUPPORT = { id: "c1", kind: "SUPPORT", participants: [member("client")] };

beforeEach(() => {
  vi.clearAllMocks();
  db.chat.findMany.mockResolvedValue([]);
  db.chat.update.mockResolvedValue({ id: "c1" });
  db.chatMessage.findMany.mockResolvedValue([]);
  db.chatMessage.update.mockResolvedValue({});
  db.chatParticipant.findMany.mockResolvedValue([]);
  db.user.findMany.mockResolvedValue([]);
});

describe("/api/admin/messenger", () => {
  it("менеджер без раздела «Мессенджер» не получает ни списка, ни переписки", async () => {
    as("m", "MANAGER", ["gazebos"]);
    db.chat.findUnique.mockResolvedValue(DIRECT);
    expect((await adminList.GET(req("/api/admin/messenger/chats"))).status).toBe(403);
    expect((await adminChat.GET(req("/api/admin/messenger/chats/c1"), chatParams)).status).toBe(403);
    expect(db.chat.findMany).not.toHaveBeenCalled();
    expect(db.chatMessage.findMany).not.toHaveBeenCalled();
  });

  it("с разделом список ограничен своими чатами и обращениями своих тем", async () => {
    as("m", "MANAGER", ["messenger", "gazebos"]);
    expect((await adminList.GET(req("/api/admin/messenger/chats"))).status).toBe(200);
    const where = JSON.stringify(db.chat.findMany.mock.calls[0][0].where);
    expect(where).toContain('"kind":{"in":["TOPIC_BOOKINGS"]}');
    expect(where).toContain('"userId":"m"');
  });

  it("чужая личная переписка закрыта даже с разделом и ролью ADMIN, архив тоже", async () => {
    as("adm", "ADMIN", ["messenger", "tasks"]);
    db.chat.findUnique.mockResolvedValue(DIRECT);
    expect((await adminChat.GET(req("/x"), chatParams)).status).toBe(403);
    const res = await adminChat.PATCH(req("/x", { method: "PATCH", body: { archived: true } }), chatParams);
    expect(res.status).toBe(403);
    expect(db.chat.update).not.toHaveBeenCalled();
  });

  it("обращение своей темы открывается, список участников отдаётся один раз", async () => {
    as("m", "MANAGER", ["messenger", "tasks"]);
    db.chat.findUnique.mockResolvedValue(SUPPORT);
    const res = await adminChat.GET(req("/api/admin/messenger/chats/c1"), chatParams);
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(Object.keys(data).sort()).toEqual(["chat", "messages", "participants"]);
    expect(data.chat).not.toHaveProperty("participants");
  });
});

describe("участники группы", () => {
  it("удалённый администратор группы не возвращает себя сам", async () => {
    as("ex", "USER");
    db.chat.findUnique.mockResolvedValue({
      id: "c1",
      kind: "GROUP",
      participants: [member("owner", "ADMIN"), member("ex", "ADMIN", new Date())],
    });
    const res = await participants.POST(
      req("/x", { method: "POST", body: { userId: "cjld2cjxh0000qzrmn831i7rn", role: "ADMIN" } }),
      chatParams,
    );
    expect(res.status).toBe(403);
    expect(db.chatParticipant.upsert).not.toHaveBeenCalled();
  });

  it("рядовой участник не архивирует группу, администратор группы — с записью в журнал", async () => {
    const group = { id: "c1", kind: "GROUP", participants: [member("owner", "ADMIN"), member("m")] };
    db.chat.findUnique.mockResolvedValue(group);
    const archive = () => chatRoute.PATCH(req("/x", { method: "PATCH", body: { archived: true } }), chatParams);

    as("m", "USER");
    expect((await archive()).status).toBe(403);
    expect(db.chat.update).not.toHaveBeenCalled();

    as("owner", "USER");
    expect((await archive()).status).toBe(200);
    expect(audit).toHaveBeenCalledWith("owner", "CHAT_ARCHIVED", "Chat", "c1");
  });
});

describe("удаление сообщения", () => {
  const msg = (chat: object) => ({ id: "m1", senderUserId: "a", createdAt: new Date(), deletedAt: null, chat });

  it("администратор без доступа к чату чужое сообщение не удаляет", async () => {
    as("adm", "ADMIN", ["messenger"]);
    db.chatMessage.findUnique.mockResolvedValue(msg(DIRECT));
    expect((await messageRoute.DELETE(req("/x", { method: "DELETE" }), messageParams)).status).toBe(403);
    expect(db.chatMessage.update).not.toHaveBeenCalled();
  });

  it("вышедший автор больше не правит свои сообщения", async () => {
    as("a", "USER");
    db.chatMessage.findUnique.mockResolvedValue(
      msg({ kind: "GROUP", participants: [member("a", "MEMBER", new Date())] }),
    );
    const res = await messageRoute.PATCH(req("/x", { method: "PATCH", body: { body: "новое" } }), messageParams);
    expect(res.status).toBe(403);
  });

  it("удаление записывается в журнал", async () => {
    as("a", "USER");
    db.chatMessage.findUnique.mockResolvedValue(msg(DIRECT));
    expect((await messageRoute.DELETE(req("/x", { method: "DELETE" }), messageParams)).status).toBe(200);
    expect(audit).toHaveBeenCalledWith("a", "CHAT_MESSAGE_DELETED", "ChatMessage", "m1", {
      chatId: "c1",
      ownMessage: true,
    });
  });
});

describe("поиск людей и курсор", () => {
  it("менеджер без раздела ищет как гость — не по всей базе", async () => {
    as("m", "MANAGER", ["gazebos"]);
    const res = await search.GET(req("/api/messenger/users/search?q=79"));
    expect(res.status).toBe(200);
    expect(db.user.findMany).not.toHaveBeenCalled();
  });

  it("битый курсор — 422, а не 500", async () => {
    as("a", "USER");
    db.chat.findUnique.mockResolvedValue(DIRECT);
    const res = await messages.GET(req("/api/messenger/chats/c1/messages?cursor=abc"), chatParams);
    expect(res.status).toBe(422);
  });
});

describe("добавление в обращение", () => {
  it.each([
    ["сотрудник входит служебным участником, а не автором", "MANAGER", "ADMIN"],
    ["коллега клиента остаётся обычным участником", "USER", "MEMBER"],
  ])("%s", async (_label, role, expected) => {
    as("admin", "SUPERADMIN");
    db.chat.findUnique.mockResolvedValue(SUPPORT);
    db.user.findUnique.mockResolvedValue({ role });
    const res = await participants.POST(req("/api/messenger/chats/c1/participants", { method: "POST", body: { userId: "cjld2cjxh0000qzrmn831i7rn" } }), chatParams);
    expect(res.status).toBe(201);
    expect(db.chatParticipant.upsert.mock.calls[0][0].create).toMatchObject({ role: expected });
  });
});
