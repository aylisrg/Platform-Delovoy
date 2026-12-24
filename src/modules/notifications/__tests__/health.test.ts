import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    module: { findUnique: vi.fn() },
    outgoingNotification: { count: vi.fn() },
    systemEvent: { findFirst: vi.fn() },
  },
}));

const redisState = { available: true };
const redisSetMock = vi.fn();
const redisIncrMock = vi.fn();
const redisExpireMock = vi.fn();
const redisDelMock = vi.fn();
vi.mock("@/lib/redis", () => ({
  redis: {
    set: (...args: unknown[]) => redisSetMock(...args),
    incr: (...args: unknown[]) => redisIncrMock(...args),
    expire: (...args: unknown[]) => redisExpireMock(...args),
    del: (...args: unknown[]) => redisDelMock(...args),
  },
  get redisAvailable() {
    return redisState.available;
  },
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import { prisma } from "@/lib/db";
import {
  TELEGRAM_TRANSPORT_FLAP_STREAK,
  notificationsHealth,
} from "../health";

const getMeMock = { ok: true, result: { username: "DelovoyPark_bot" } };
const getChatMock = { ok: true, result: { title: "Деловой Парк Администраторы" } };

function setupFetch(responses: Record<string, object>) {
  mockFetch.mockImplementation(async (url: string) => {
    for (const [key, body] of Object.entries(responses)) {
      if (String(url).includes(key)) {
        return { json: async () => body };
      }
    }
    return { json: async () => ({ ok: false, description: "not found" }) };
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.TELEGRAM_BOT_TOKEN = "test-token";
  process.env.TELEGRAM_ADMIN_CHAT_ID = "-100admingroup";
  process.env.TELEGRAM_OWNER_CHAT_ID = "1234owner";

  redisSetMock.mockReset();
  redisSetMock.mockResolvedValue("OK");
  redisIncrMock.mockReset();
  redisIncrMock.mockResolvedValue(1);
  redisExpireMock.mockReset();
  redisExpireMock.mockResolvedValue(1);
  redisDelMock.mockReset();
  redisDelMock.mockResolvedValue(1);
  redisState.available = true;

  vi.mocked(prisma.module.findUnique).mockResolvedValue(null);
  vi.mocked(prisma.outgoingNotification.count).mockResolvedValue(0);
  // Мок для cron-heartbeat (SystemEvent.findFirst) — по умолчанию свежее
  // событие; кто хочет протухший/отсутствующий — переопределяет сам.
  vi.mocked(prisma.systemEvent.findFirst).mockResolvedValue({
    id: "ev0",
    createdAt: new Date(),
  } as never);
});

describe("notificationsHealth", () => {
  it("returns ok=true when bot reachable, chats accessible, queue clean", async () => {
    setupFetch({ getMe: getMeMock, getChat: getChatMock });

    const result = await notificationsHealth();

    expect(result.ok).toBe(true);
    expect(result.checks.botToken.ok).toBe(true);
    expect(result.checks.botToken.username).toBe("DelovoyPark_bot");
    expect(result.checks.adminChat.ok).toBe(true);
    expect(result.checks.adminChat.title).toBe("Деловой Парк Администраторы");
    expect(result.checks.ownerChat.ok).toBe(true);
    expect(result.checks.queue.pending).toBe(0);
    expect(result.checks.queue.failedLastHour).toBe(0);
  });

  it("returns ok=false when TELEGRAM_BOT_TOKEN is missing", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;

    const result = await notificationsHealth();

    expect(result.ok).toBe(false);
    expect(result.checks.botToken.ok).toBe(false);
    expect(result.checks.botToken.reason).toMatch(/not set/);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("returns ok=false when getMe fails (invalid token)", async () => {
    setupFetch({ getMe: { ok: false, description: "Unauthorized" } });

    const result = await notificationsHealth();

    expect(result.ok).toBe(false);
    expect(result.checks.botToken.ok).toBe(false);
    expect(result.checks.botToken.reason).toBe("Unauthorized");
  });

  it("returns ok=false when getChat fails for admin chat (bot kicked)", async () => {
    setupFetch({
      getMe: getMeMock,
      getChat: { ok: false, description: "chat not found" },
    });

    const result = await notificationsHealth();

    expect(result.ok).toBe(false);
    expect(result.checks.adminChat.ok).toBe(false);
    expect(result.checks.adminChat.reason).toBe("chat not found");
  });

  it("returns ok=false when TELEGRAM_ADMIN_CHAT_ID is missing", async () => {
    delete process.env.TELEGRAM_ADMIN_CHAT_ID;
    setupFetch({ getMe: getMeMock });

    const result = await notificationsHealth();

    expect(result.ok).toBe(false);
    expect(result.checks.adminChat.ok).toBe(false);
    expect(result.checks.adminChat.reason).toMatch(/not set/);
  });

  it("returns ok=false when failedLastHour > 0", async () => {
    setupFetch({ getMe: getMeMock, getChat: getChatMock });
    vi.mocked(prisma.outgoingNotification.count)
      .mockResolvedValueOnce(3)  // pending
      .mockResolvedValueOnce(5); // failedLastHour

    const result = await notificationsHealth();

    expect(result.ok).toBe(false);
    expect(result.checks.queue.pending).toBe(3);
    expect(result.checks.queue.failedLastHour).toBe(5);
  });

  it("отказ на стороне адресата (бот заблокирован) — не поломка пайплайна", async () => {
    setupFetch({ getMe: getMeMock, getChat: getChatMock });
    // Настоящая семантика фильтра: за час упали BOT_BLOCKED и сбой без кода.
    const failures: Array<string | null> = ["BOT_BLOCKED"];
    type Where = { status: unknown; OR?: Array<{ failureCode: null | { notIn: string[] } }> };
    vi.mocked(prisma.outgoingNotification.count).mockImplementation((async ({ where }: { where: Where }) => {
      if (where.status !== "FAILED") return 0;
      return failures.filter(
        (code) =>
          !where.OR ||
          where.OR.some(({ failureCode: f }) => (f === null ? code === null : code !== null && !f.notIn.includes(code)))
      ).length;
    }) as never);

    expect((await notificationsHealth()).ok).toBe(true);

    failures.push(null);
    const broken = await notificationsHealth();
    expect(broken.ok).toBe(false);
    expect(broken.checks.queue.failedLastHour).toBe(1);
  });

  it("heartbeat: берёт строку крона, а до первого прогона после выкладки — старую историю", async () => {
    setupFetch({ getMe: getMeMock, getChat: getChatMock });
    const legacy = new Date(Date.now() - 2 * 60_000);
    vi.mocked(prisma.systemEvent.findFirst).mockImplementation((async ({ where }: { where: { id?: string } }) =>
      where.id ? null : { id: "legacy", createdAt: legacy }) as never);
    expect((await notificationsHealth()).checks.cron.lastRunAt).toBe(legacy.toISOString());

    const fresh = new Date();
    vi.mocked(prisma.systemEvent.findFirst).mockImplementation((async ({ where }: { where: { id?: string } }) =>
      where.id === "heartbeat:cron.processOutgoing" ? { id: where.id, createdAt: fresh } : { id: "legacy", createdAt: legacy }) as never);
    expect((await notificationsHealth()).checks.cron.lastRunAt).toBe(fresh.toISOString());
  });

  it("includes cron heartbeat when SystemEvent exists", async () => {
    setupFetch({ getMe: getMeMock, getChat: getChatMock });
    const past = new Date(Date.now() - 3 * 60_000); // 3 minutes ago
    vi.mocked(prisma.systemEvent.findFirst).mockResolvedValue({
      id: "ev1",
      createdAt: past,
    } as never);

    const result = await notificationsHealth();

    expect(result.checks.cron.lastRunAt).toBe(past.toISOString());
    expect(result.checks.cron.staleMin).toBeGreaterThanOrEqual(2);
    expect(result.checks.cron.staleMin).toBeLessThan(5);
  });

  it("#917: ok=false when process-outgoing cron is silent and overdue messages exist", async () => {
    setupFetch({ getMe: getMeMock, getChat: getChatMock });
    vi.mocked(prisma.outgoingNotification.count)
      .mockResolvedValueOnce(19) // pending
      .mockResolvedValueOnce(0) // failedLastHour
      .mockResolvedValueOnce(19); // overdue
    vi.mocked(prisma.systemEvent.findFirst).mockImplementation((async (args: { where: { source: string } }) =>
      args.where.source === "cron.processOutgoing" ? null : { id: "hb", createdAt: new Date() }) as never);

    const result = await notificationsHealth();

    expect(result.ok).toBe(false);
    expect(result.checks.queue.overdue).toBe(19);
    expect(result.checks.cron.ok).toBe(false);
    expect(result.checks.cron.reason).toContain("19");
  });

  it("#917: silent cron with an empty queue does not fail health", async () => {
    setupFetch({ getMe: getMeMock, getChat: getChatMock });
    vi.mocked(prisma.systemEvent.findFirst).mockImplementation((async (args: { where: { source: string } }) =>
      args.where.source === "cron.processOutgoing" ? null : { id: "hb", createdAt: new Date() }) as never);

    const result = await notificationsHealth();

    expect(result.ok).toBe(true);
    expect(result.checks.cron.ok).toBeUndefined();
  });

  it("probes bot token, admin chat, and owner chat concurrently, not sequentially", async () => {
    // Issue #708 / #455 п.5: три Telegram-пробы шли по очереди, и при
    // деградации транспорта (каждая проба до 5с) суммарный бюджет здоровья
    // подбирался к 15с — почти вплотную к 20с таймауту внешнего watchdog'а.
    // Если пробы параллельны, все три вызова fetch стартуют, не дожидаясь
    // резолва предыдущего.
    let callCount = 0;
    const releasers: Array<() => void> = [];
    mockFetch.mockImplementation(() => {
      callCount++;
      return new Promise((resolve) => {
        releasers.push(() => resolve({ json: async () => getMeMock }));
      });
    });

    const resultPromise = notificationsHealth();

    // Дать осесть только уже готовым микрозадачам (DB-вызов перед пробами) —
    // без реальной задержки: если бы пробы шли последовательно, здесь был бы
    // только 1 вызов fetch, а следующий начался бы лишь после его резолва.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(callCount).toBe(3);

    releasers.forEach((release) => release());
    await resultPromise;
  });

  it("still returns data when DB is unavailable (queue/cron checks fail gracefully)", async () => {
    setupFetch({ getMe: getMeMock, getChat: getChatMock });
    vi.mocked(prisma.outgoingNotification.count).mockRejectedValue(new Error("DB down"));
    vi.mocked(prisma.systemEvent.findFirst).mockRejectedValue(new Error("DB down"));

    const result = await notificationsHealth();

    expect(result.checks.botToken.ok).toBe(true);
    expect(result.checks.queue.pending).toBe(0);
    expect(result.checks.queue.failedLastHour).toBe(0);
    expect(result.checks.cron.lastRunAt).toBeNull();
  });

  describe("транспортные флапы Telegram-проб — повтор и гистерезис (issue #708)", () => {
    /** fetch: URL с ключом из `flaky` падает транспортом первые `times` раз, дальше — как обычно. */
    function setupFlakyFetch(flaky: Record<string, number>, responses: Record<string, object>) {
      const left = { ...flaky };
      mockFetch.mockImplementation(async (url: string) => {
        for (const key of Object.keys(left)) {
          if (String(url).includes(key) && left[key] > 0) {
            left[key]--;
            throw new TypeError("fetch failed");
          }
        }
        for (const [key, body] of Object.entries(responses)) {
          if (String(url).includes(key)) return { json: async () => body };
        }
        return { json: async () => ({ ok: false, description: "not found" }) };
      });
    }
    const calls = (key: string) => mockFetch.mock.calls.filter(([u]) => String(u).includes(key)).length;

    it("транспортный сбой → одна повторная попытка; успех со второго раза → ok:true, серия сброшена", async () => {
      setupFlakyFetch({ getMe: 1 }, { getMe: getMeMock, getChat: getChatMock });

      const result = await notificationsHealth();

      expect(result.ok).toBe(true);
      expect(result.degraded).toBeUndefined();
      expect(result.checks.botToken).toMatchObject({ ok: true, username: "DelovoyPark_bot" });
      expect(calls("getMe")).toBe(2);
      expect(redisIncrMock).not.toHaveBeenCalled();
      expect(redisDelMock).toHaveBeenCalledOnce();
    });

    it("сбой и после повтора, серия 1 из 3 → ok:true с degraded, проба помечена transportError", async () => {
      setupFlakyFetch({ getChat: 10 }, { getMe: getMeMock });
      redisIncrMock.mockResolvedValue(1);

      const result = await notificationsHealth();

      expect(result.ok).toBe(true);
      expect(result.degraded).toMatchObject({ flapStreak: 1, failedProbes: ["adminChat", "ownerChat"] });
      expect(result.degraded?.reason).toContain("серия 1 из 3");
      expect(result.checks.adminChat).toMatchObject({ ok: false, transportError: true });
      expect(result.checks.adminChat.reason).toMatch(/fetch failed/);
      expect(redisIncrMock).toHaveBeenCalledWith("notifications:health:telegram-transport-flap-streak");
      expect(redisExpireMock).toHaveBeenCalledWith("notifications:health:telegram-transport-flap-streak", 30 * 60);
      expect(redisDelMock).not.toHaveBeenCalled();
    });

    it("серия дошла до порога → ok:false: настоящий обрыв остаётся инцидентом", async () => {
      setupFlakyFetch({ getMe: 10 }, { getChat: getChatMock });
      redisIncrMock.mockResolvedValue(TELEGRAM_TRANSPORT_FLAP_STREAK);

      const result = await notificationsHealth();

      expect(result.ok).toBe(false);
      expect(result.degraded).toBeUndefined();
      expect(result.checks.botToken.ok).toBe(false);
    });

    it("ошибка API (Unauthorized) — не транспорт: без повтора и без гистерезиса, ok:false сразу", async () => {
      setupFetch({ getMe: { ok: false, description: "Unauthorized" }, getChat: getChatMock });

      const result = await notificationsHealth();

      expect(result.ok).toBe(false);
      expect(result.checks.botToken.transportError).toBeFalsy();
      expect(calls("getMe")).toBe(1);
      expect(redisIncrMock).not.toHaveBeenCalled();
    });

    it("смешанный отказ (транспорт + «chat not found») — серия не считается, ok:false", async () => {
      setupFlakyFetch({ getMe: 10 }, { getChat: { ok: false, description: "chat not found" } });

      const result = await notificationsHealth();

      expect(result.ok).toBe(false);
      expect(redisIncrMock).not.toHaveBeenCalled();
    });

    it("Redis недоступен → гистерезиса нет, поведение прежнее (ok:false)", async () => {
      redisState.available = false;
      setupFlakyFetch({ getMe: 10 }, { getChat: getChatMock });

      const result = await notificationsHealth();

      expect(result.ok).toBe(false);
      expect(redisIncrMock).not.toHaveBeenCalled();
    });

    it("Redis упал на INCR → ok:false, ошибка не пробрасывается", async () => {
      redisIncrMock.mockRejectedValue(new Error("ECONNRESET"));
      setupFlakyFetch({ getMe: 10 }, { getChat: getChatMock });

      await expect(notificationsHealth()).resolves.toMatchObject({ ok: false });
    });

    it("здоровые пробы при упавшем DEL — ok:true, ошибка Redis проглочена", async () => {
      redisDelMock.mockRejectedValue(new Error("ECONNRESET"));
      setupFetch({ getMe: getMeMock, getChat: getChatMock });

      await expect(notificationsHealth()).resolves.toMatchObject({ ok: true });
    });
  });

  describe("без внешних heartbeat-ов (контур owner-decisions удалён)", () => {
    it("нет ни одного heartbeat-события при заданном TELEGRAM_OWNER_CHAT_ID → ok:true", async () => {
      setupFetch({ getMe: getMeMock, getChat: getChatMock });
      vi.mocked(prisma.systemEvent.findFirst).mockResolvedValue(null);

      const result = await notificationsHealth();

      expect(result.ok).toBe(true);
      expect(result.checks).not.toHaveProperty("ownerDecisions");
    });
  });
});
