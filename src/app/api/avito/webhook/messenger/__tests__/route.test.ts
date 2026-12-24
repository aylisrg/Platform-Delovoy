import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const m = vi.hoisted(() => ({
  secret: vi.fn(),
  route: vi.fn(),
  log: vi.fn(),
  zadd: vi.fn(),
  hits: 1,
}));

vi.mock("@/lib/db", () => ({ prisma: { avitoIntegration: { findUnique: m.secret } } }));
vi.mock("@/lib/redis", () => ({
  redisAvailable: true,
  redis: {
    pipeline: () => ({
      zremrangebyscore: vi.fn(),
      zadd: m.zadd,
      zcard: vi.fn(),
      expire: vi.fn(),
      exec: async () => [[null, 0], [null, 1], [null, m.hits], [null, 1]],
    }),
  },
}));
vi.mock("@/lib/logger", () => ({ logEvent: m.log }));
vi.mock("@/lib/avito/lead-routing", () => ({ routeInboundMessage: m.route }));
vi.mock("@/lib/avito/lead-notify", () => ({ dispatchLeadNotification: vi.fn(async () => undefined) }));

import { POST } from "../route";

const post = (token: string | null, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest(`http://localhost/api/avito/webhook/messenger${token === null ? "" : `?token=${token}`}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        id: "evt",
        payload: { type: "message", value: { id: "m1", chat_id: "c1", author_id: 5, created: 1714300000, type: "text", content: { text: "Привет" } } },
      }),
    }),
  );

beforeEach(() => {
  vi.clearAllMocks();
  m.hits = 1;
  m.secret.mockResolvedValue({ webhookSecret: "right" });
  m.route.mockResolvedValue({ idempotent: true });
});

describe("POST /api/avito/webhook/messenger", () => {
  it("принимает сообщение с верным токеном", async () => {
    expect((await post("right")).status).toBe(200);
    expect(m.route).toHaveBeenCalledOnce();
  });

  it.each([
    ["без токена", null, "right"],
    ["с пустым токеном", "", "right"],
    ["с чужим токеном", "wrong", "right"],
    ["когда секрет не задан", "any", null],
    ["когда секрет — пустая строка", "", ""],
  ])("не обрабатывает запрос %s", async (_name, token, secret) => {
    m.secret.mockResolvedValue({ webhookSecret: secret });
    expect((await post(token)).status).toBe(200);
    expect(m.route).not.toHaveBeenCalled();
  });

  it("сверх лимита не читает секрет и пишет одно событие на всплеск", async () => {
    m.hits = 11;
    await post("wrong");
    m.hits = 12;
    await post("wrong");
    expect(m.secret).not.toHaveBeenCalled();
    expect(m.log).toHaveBeenCalledTimes(1);
  });

  it("считает лимит по адресу от nginx, а не по подставленному X-Forwarded-For", async () => {
    await post("right", { "x-forwarded-for": "1.1.1.1, 9.9.9.9", "x-real-ip": "9.9.9.9" });
    expect(m.zadd.mock.calls[0][0]).toBe("avito:webhook:msg:9.9.9.9");
  });
});
