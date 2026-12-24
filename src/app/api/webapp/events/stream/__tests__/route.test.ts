import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const { state, open, db } = vi.hoisted(() => ({
  state: {
    session: null as { user: { id: string; role: string } } | null,
    auth: { sessionVersion: 1, role: "USER", merged: false } as object | null,
    kinds: [] as string[],
  },
  /** Открытые подписки: канал → число слушателей. */
  open: new Map<string, number>(),
  db: { chat: { findMany: vi.fn() } },
}));

const track = (channel: string) => {
  open.set(channel, (open.get(channel) ?? 0) + 1);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const left = (open.get(channel) ?? 1) - 1;
    if (left === 0) open.delete(channel);
    else open.set(channel, left);
  };
};

vi.mock("@/lib/auth", () => ({ auth: async () => state.session }));
vi.mock("@/lib/db", () => ({ prisma: db }));
vi.mock("@/lib/session-revocation", () => ({ getAuthState: async () => state.auth }));
vi.mock("@/lib/realtime/presence", () => ({ markOnline: vi.fn(), markOffline: vi.fn() }));
vi.mock("@/lib/user-events", () => ({
  subscribeUserEvents: (id: string) => track(`user:${id}`),
  subscribeChatEvents: (id: string) => track(`chat:${id}`),
  subscribeStaffChatEvents: (kind: string) => track(`staff:${kind}`),
}));
vi.mock("@/modules/messenger/access", async (original) => ({
  ...(await original<typeof import("@/modules/messenger/access")>()),
  getStaffChatKinds: async () => state.kinds,
}));

import { GET } from "../route";

let ac: AbortController;
const connect = async (chats: string) => {
  ac = new AbortController();
  const res = await GET(
    new NextRequest(`http://localhost/api/webapp/events/stream?chats=${chats}`, { signal: ac.signal }),
  );
  await vi.advanceTimersByTimeAsync(0);
  return res;
};
const row = (id: string, kind: string, participants: object[]) => ({ id, kind, participants });
const mine = (leftAt: Date | null = null) => [{ userId: "u", role: "MEMBER", leftAt }];
const channels = () => [...open.keys()].sort();

beforeEach(() => {
  vi.useFakeTimers();
  open.clear();
  state.session = { user: { id: "u", role: "USER" } };
  state.auth = { sessionVersion: 1, role: "USER", merged: false };
  state.kinds = [];
  db.chat.findMany.mockReset().mockResolvedValue([]);
});

afterEach(async () => {
  ac.abort();
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
});

describe("GET /api/webapp/events/stream", () => {
  it("подписывает только на чаты, где пользователь действующий участник", async () => {
    db.chat.findMany.mockResolvedValue([
      row("own", "DIRECT", mine()),
      row("left", "GROUP", mine(new Date())),
      row("foreign", "DIRECT", []),
    ]);
    await connect("own,left,foreign");
    expect(channels()).toEqual(["chat:own", "user:u"]);
  });

  it("выход из чата снимает подписку на ближайшем keepalive", async () => {
    db.chat.findMany.mockResolvedValue([row("own", "GROUP", mine())]);
    await connect("own");
    db.chat.findMany.mockResolvedValue([row("own", "GROUP", mine(new Date()))]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(channels()).toEqual(["user:u"]);
  });

  it("смена версии сессии закрывает поток", async () => {
    await connect("");
    expect(channels()).toEqual(["user:u"]);
    state.auth = { sessionVersion: 2, role: "USER", merged: false };
    await vi.advanceTimersByTimeAsync(30_000);
    expect(channels()).toEqual([]);
  });

  it("сотрудник слушает обращения своих тем, пока раздел выдан", async () => {
    state.session = { user: { id: "u", role: "MANAGER" } };
    state.kinds = ["SUPPORT"];
    await connect("");
    expect(channels()).toEqual(["staff:SUPPORT", "user:u"]);
    state.kinds = [];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(channels()).toEqual(["user:u"]);
  });

  it("число чатов в запросе ограничено", async () => {
    await connect(Array.from({ length: 200 }, (_, i) => `c${i}`).join(","));
    expect(db.chat.findMany.mock.calls[0][0].where.id.in).toHaveLength(50);
  });
});
