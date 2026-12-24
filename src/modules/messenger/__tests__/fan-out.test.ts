/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const { db, toParticipant, toStaff, toAdmin, dispatch, kinds } = vi.hoisted(() => ({
  db: {
    chat: { findUnique: vi.fn(), findUniqueOrThrow: vi.fn() },
    chatMessage: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  toParticipant: vi.fn(),
  toStaff: vi.fn(),
  toAdmin: vi.fn(),
  dispatch: vi.fn(),
  kinds: vi.fn(),
}));

vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/user-events", () => ({
  broadcastToParticipant: toParticipant,
  broadcastToStaffChats: toStaff,
  broadcastToChat: vi.fn(),
}));
vi.mock("@/lib/admin-events", () => ({ broadcastAdminEvent: toAdmin }));
vi.mock("@/lib/realtime/presence", () => ({ isOnline: vi.fn().mockResolvedValue(false) }));
vi.mock("@/modules/notifications/dispatch/dispatcher", () => ({ dispatch }));
vi.mock("../access", async (original) => ({
  ...(await original<typeof import("../access")>()),
  getStaffChatKinds: kinds,
}));

import { sendMessage } from "../service";

const message = {
  id: "m1",
  chatId: "c1",
  senderUserId: "client",
  body: "Секретный текст",
  clientId: "k1",
  editedAt: null,
  deletedAt: null,
  createdAt: new Date("2026-12-24T10:00:00Z"),
  sender: { id: "client", name: "Клиент", image: null },
  receipts: [],
};
const settle = () => new Promise((r) => setTimeout(r, 0));
const p = (userId: string, role: "MEMBER" | "ADMIN" = "MEMBER") => ({ userId, role, mutedUntil: null });

beforeEach(() => {
  vi.clearAllMocks();
  db.chatMessage.findUnique.mockResolvedValue(null);
  dispatch.mockResolvedValue(undefined);
  kinds.mockResolvedValue([]);
  db.$transaction.mockImplementation(async (fn: any) =>
    fn({
      chatMessage: { create: async () => message },
      chat: { update: async () => ({ id: "c1", lastMessageAt: message.createdAt, kind: "SUPPORT" }) },
      chatParticipant: { updateMany: vi.fn(), upsert: vi.fn() },
    }),
  );
});

describe("новое обращение клиента", () => {
  it("доходит до сотрудников, хотя других участников в чате ещё нет", async () => {
    db.chat.findUnique.mockResolvedValue({ kind: "SUPPORT", participants: [p("client")] });
    await sendMessage({ chatId: "c1", senderUserId: "client", body: "x" });
    await settle();

    expect(toStaff).toHaveBeenCalledTimes(1);
    expect(toStaff.mock.calls[0][0]).toBe("SUPPORT");
    expect(toAdmin).toHaveBeenCalledTimes(1);
  });

  it("колокольчик звонит один раз при любом числе ответивших и без текста сообщения", async () => {
    db.chat.findUnique.mockResolvedValue({
      kind: "SUPPORT",
      participants: [p("client"), p("s1", "ADMIN"), p("s2", "ADMIN")],
    });
    await sendMessage({ chatId: "c1", senderUserId: "client", body: "x" });
    await settle();

    expect(toAdmin).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(toAdmin.mock.calls[0][0])).not.toContain("Секретный");
  });

  it("пуш получает только сотрудник, у которого раздел ещё есть", async () => {
    db.chat.findUnique.mockResolvedValue({
      kind: "SUPPORT",
      participants: [p("client"), p("active", "ADMIN"), p("revoked", "ADMIN")],
    });
    kinds.mockImplementation(async (id: string) => (id === "active" ? ["SUPPORT"] : []));
    await sendMessage({ chatId: "c1", senderUserId: "client", body: "x" });
    await settle();

    expect(dispatch.mock.calls.map((c) => c[0].userId)).toEqual(["active"]);
  });
});

it("личная переписка не попадает ни в колокольчик, ни в канал сотрудников", async () => {
  db.chat.findUnique.mockResolvedValue({ kind: "DIRECT", participants: [p("client"), p("friend")] });
  await sendMessage({ chatId: "c1", senderUserId: "client", body: "x" });
  await settle();

  expect(toAdmin).not.toHaveBeenCalled();
  expect(toStaff).not.toHaveBeenCalled();
  expect(toParticipant.mock.calls.map((c) => c[0])).toEqual(["client", "friend"]);
});

it("одновременный повтор с тем же clientId возвращает уже созданное сообщение", async () => {
  db.$transaction.mockRejectedValue(
    new Prisma.PrismaClientKnownRequestError("dup", { code: "P2002", clientVersion: "x" }),
  );
  db.chatMessage.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(message);
  db.chat.findUniqueOrThrow.mockResolvedValue({ id: "c1", lastMessageAt: message.createdAt });

  const result = await sendMessage({ chatId: "c1", senderUserId: "client", body: "x", clientId: "k1" });
  await settle();
  expect(result.message.id).toBe("m1");
  expect(toParticipant).not.toHaveBeenCalled();
});
