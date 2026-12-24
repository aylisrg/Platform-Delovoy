/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock prisma before importing service
vi.mock("@/lib/db", () => ({
  prisma: {
    chat: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
      count: vi.fn().mockResolvedValue(0),
    },
    chatParticipant: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      upsert: vi.fn(),
    },
    chatMessage: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      count: vi.fn().mockResolvedValue(0),
    },
    chatMessageReceipt: {
      createMany: vi.fn(),
    },
    booking: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    rentalContract: { findMany: vi.fn() },
    tenant: { findMany: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/db";
import {
  canStartDirect,
  getHealthMetrics,
  sendMessage,
  listChatsForAdmin,
  listChatsForUser,
  searchUsers,
} from "../service";

beforeEach(() => {
  vi.clearAllMocks();
});

// ── getHealthMetrics ──────────────────────────────────────────────────────

describe("getHealthMetrics", () => {
  it("returns chat and message counts", async () => {
    vi.mocked(prisma.chat.count).mockResolvedValue(3);
    vi.mocked(prisma.chatMessage.count).mockResolvedValue(42);
    const metrics = await getHealthMetrics();
    expect(metrics.chatCount).toBe(3);
    expect(metrics.messageCount).toBe(42);
  });

  it("excludes soft-deleted messages from messageCount (issue #650, тот же баг что #489/#557/#620)", async () => {
    await getHealthMetrics();

    expect(prisma.chatMessage.count).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ deletedAt: null }) })
    );
  });
});

// ── sendMessage idempotency ───────────────────────────────────────────────

describe("sendMessage", () => {
  it("returns existing message if clientId already used", async () => {
    const existingMsg = {
      id: "msg1",
      chatId: "chat1",
      senderUserId: "user1",
      body: "Hello",
      clientId: "key123",
      editedAt: null,
      deletedAt: null,
      createdAt: new Date(),
      sender: { id: "user1", name: "Alice", image: null },
      receipts: [],
    };
    vi.mocked(prisma.chatMessage.findUnique).mockResolvedValue(existingMsg as any);

    const result = await sendMessage({
      chatId: "chat1",
      senderUserId: "user1",
      body: "Hello",
      clientId: "key123",
    });

    expect(result.message.id).toBe("msg1");
    // Should NOT create a new message.
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("creates new message via transaction when no clientId match", async () => {
    vi.mocked(prisma.chatMessage.findUnique).mockResolvedValue(null);

    const newMsg = {
      id: "msg2",
      chatId: "chat1",
      senderUserId: "user1",
      body: "Hi",
      clientId: null,
      editedAt: null,
      deletedAt: null,
      createdAt: new Date(),
      sender: { id: "user1", name: "Alice", image: null },
      receipts: [],
    };

    vi.mocked(prisma.$transaction).mockImplementation(async (fn: any) => {
      const fakeTx = {
        chatMessage: {
          create: vi.fn().mockResolvedValue(newMsg),
        },
        chat: {
          update: vi.fn().mockResolvedValue({ id: "chat1", lastMessageAt: new Date(), kind: "SUPPORT" }),
        },
        chatParticipant: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          upsert: vi.fn(),
        },
      };
      return fn(fakeTx);
    });

    const result = await sendMessage({
      chatId: "chat1",
      senderUserId: "user1",
      body: "Hi",
    });

    expect(result.message.id).toBe("msg2");
    expect(prisma.$transaction).toHaveBeenCalled();
  });
});

// ── canStartDirect eligibility ────────────────────────────────────────────

describe("canStartDirect", () => {
  beforeEach(() => {
    vi.mocked(prisma.chatParticipant.findMany).mockResolvedValue([]);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.rentalContract.findMany).mockResolvedValue([]);
  });

  it("returns false when same user id", async () => {
    const result = await canStartDirect("user1", "user1");
    expect(result.ok).toBe(false);
  });

  it("returns false when no shared connections", async () => {
    const result = await canStartDirect("userA", "userB");
    expect(result.ok).toBe(false);
  });

  it("бронь одного и того же ресурса — не связь: гости не видят друг друга", async () => {
    vi.mocked(prisma.booking.findMany).mockResolvedValue([{ resourceId: "gazebo1" } as any]);
    vi.mocked(prisma.booking.findFirst).mockResolvedValue({ id: "b2" } as any);

    const result = await canStartDirect("userA", "userB");
    expect(result).toEqual({ ok: false, reason: "no_shared_connection" });
  });

  it("соседи по офису связаны через подтверждённый email арендатора", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      email: "A@firm.ru",
      emailVerified: new Date(),
    } as any);
    vi.mocked(prisma.rentalContract.findMany).mockResolvedValue([
      { officeId: "office1", tenantId: "t1" } as any,
    ]);
    vi.mocked(prisma.tenant.findMany).mockResolvedValue([
      { email: "a@firm.ru", emailsExtra: ["B@firm.ru"] } as any,
    ]);
    vi.mocked(prisma.user.findMany).mockResolvedValue([{ id: "userA" }, { id: "userB" }] as any);

    expect(await canStartDirect("userA", "userB")).toEqual({ ok: true, reason: "shared_office" });
    expect((await canStartDirect("userA", "stranger")).ok).toBe(false);

    const where = vi.mocked(prisma.user.findMany).mock.calls[0][0]?.where as any;
    expect(where.emailVerified).toEqual({ not: null });
    expect(where.OR.map((c: any) => c.email.equals)).toEqual(["a@firm.ru", "b@firm.ru"]);
  });

  it("неподтверждённый email связи с арендатором не даёт", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      email: "a@firm.ru",
      emailVerified: null,
    } as any);
    expect((await canStartDirect("userA", "userB")).ok).toBe(false);
    expect(prisma.rentalContract.findMany).not.toHaveBeenCalled();
  });

  it("returns true when both share an admin-created group chat", async () => {
    vi.mocked(prisma.chatParticipant.findMany).mockResolvedValue([
      { userId: "userA" },
      { userId: "userB" },
    ] as any);

    const result = await canStartDirect("userA", "userB");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.reason).toBe("admin_created");
    }
  });
});

// ── searchUsers ───────────────────────────────────────────────────────────

describe("searchUsers", () => {
  beforeEach(() => {
    vi.mocked(prisma.chatParticipant.findMany).mockResolvedValue([]);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.user.findMany).mockResolvedValue([]);
  });

  it("гость без связей не ищет по базе вовсе", async () => {
    expect(await searchUsers("ива", 10, "guest", false)).toEqual([]);
    expect(prisma.user.findMany).not.toHaveBeenCalled();
  });

  it("гость ищет только среди связей и только по имени", async () => {
    vi.mocked(prisma.chatParticipant.findMany).mockResolvedValue([
      { userId: "guest" },
      { userId: "mate" },
    ] as any);
    await searchUsers("ива", 10, "guest", false);
    expect(vi.mocked(prisma.user.findMany).mock.calls[0][0]?.where).toEqual({
      id: { in: ["mate"], not: "guest" },
      name: { contains: "ива", mode: "insensitive" },
    });
  });

  it("сотрудник ищет по всей базе, но контакты в ответ не попадают", async () => {
    await searchUsers("ива", 10, "staff", true);
    const args = vi.mocked(prisma.user.findMany).mock.calls[0][0];
    expect(args?.where?.OR).toHaveLength(3);
    expect(args?.select).toEqual({ id: true, name: true, image: true });
  });
});

// ── listChatsForUser ──────────────────────────────────────────────────────

describe("listChatsForUser", () => {
  it("returns empty list when no chats", async () => {
    vi.mocked(prisma.chat.findMany).mockResolvedValue([]);
    const result = await listChatsForUser("user1");
    expect(result.chats).toHaveLength(0);
    expect(result.nextCursor).toBeNull();
  });

  it("returns chats with participant unread count for the requesting user", async () => {
    const now = new Date();
    vi.mocked(prisma.chat.findMany).mockResolvedValue([
      {
        id: "chat1",
        kind: "SUPPORT",
        title: null,
        createdByUserId: "user1",
        lastMessageAt: now,
        archivedAt: null,
        createdAt: now,
        participants: [
          {
            userId: "user1",
            role: "MEMBER",
            joinedAt: now,
            leftAt: null,
            unreadCount: 5,
            mutedUntil: null,
            user: { name: "Alice", image: null },
          },
        ],
        messages: [],
      },
    ] as any);

    const result = await listChatsForUser("user1");
    expect(result.chats).toHaveLength(1);
    expect(result.chats[0].unreadCount).toBe(5);
    expect(result.chats[0].kind).toBe("SUPPORT");
  });

  it("«Непрочитанные» отбирает сервер, а не экран по одной странице, и видимость не расширяет", async () => {
    vi.mocked(prisma.chat.findMany).mockResolvedValue([]);
    await listChatsForUser("user1", { hasUnread: true });
    const and = vi.mocked(prisma.chat.findMany).mock.lastCall![0]!.where!.AND as unknown[];
    expect(and).toContainEqual({
      OR: [
        { participants: { some: { userId: "user1", leftAt: null, unreadCount: { gt: 0 } } } },
        { participants: { none: { userId: "user1", leftAt: null } } },
      ],
    });
    // условие видимости — отдельным элементом AND, поэтому второе «ИЛИ» чужих чатов не откроет
    await listChatsForUser("user1", {});
    const visibleOnly = vi.mocked(prisma.chat.findMany).mock.lastCall![0]!.where!.AND as unknown[];
    expect(and[0]).toEqual(visibleOnly[0]);
  });

  it("сотрудник видит обращения своих разделов, клиентское сообщение помечено", async () => {
    const now = new Date();
    vi.mocked(prisma.chat.findMany).mockResolvedValue([
      {
        id: "chat1",
        kind: "SUPPORT",
        title: null,
        createdByUserId: "client",
        lastMessageAt: now,
        archivedAt: null,
        createdAt: now,
        participants: [
          {
            userId: "client",
            role: "MEMBER",
            joinedAt: now,
            leftAt: null,
            unreadCount: 0,
            mutedUntil: null,
            user: { name: "Клиент", image: null },
          },
        ],
        messages: [
          {
            id: "m1",
            chatId: "chat1",
            senderUserId: "client",
            body: "Здравствуйте",
            clientId: null,
            editedAt: null,
            deletedAt: null,
            createdAt: now,
            sender: { id: "client", name: "Клиент", image: null },
            receipts: [],
          },
        ],
      },
    ] as any);

    const result = await listChatsForUser("staff", { staffKinds: ["SUPPORT"] });
    const where = vi.mocked(prisma.chat.findMany).mock.calls[0][0]?.where as any;
    expect(where.AND[0].OR).toContainEqual({ kind: { in: ["SUPPORT"] } });
    expect(result.chats[0].unreadCount).toBe(1);
  });

  it("курсор и поиск доходят до запроса", async () => {
    vi.mocked(prisma.chat.findMany).mockResolvedValue([]);
    await listChatsForUser("user1", { search: "ива", cursor: "2026-01-01T00:00:00.000Z" });
    const where = JSON.stringify(vi.mocked(prisma.chat.findMany).mock.calls[0][0]?.where);
    expect(where).toContain('"contains":"ива"');
    expect(where).toContain('"lt":"2026-01-01T00:00:00.000Z"');
  });
});

describe("listChatsForAdmin", () => {
  it("userId и hasUnread действуют вместе и не затирают друг друга", async () => {
    vi.mocked(prisma.chat.findMany).mockResolvedValue([]);
    await listChatsForAdmin({
      userId: "client",
      hasUnread: true,
      viewer: { userId: "staff", staffKinds: ["SUPPORT"] },
    });
    const where = vi.mocked(prisma.chat.findMany).mock.calls[0][0]?.where as any;
    expect(where.AND).toHaveLength(3);
    expect(where.AND).toContainEqual({ participants: { some: { userId: "client", leftAt: null } } });
    expect(where.AND).toContainEqual({ participants: { some: { unreadCount: { gt: 0 } } } });
  });
});
