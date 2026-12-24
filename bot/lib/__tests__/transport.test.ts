import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Bot } from "grammy";
import { createBotTransport, RECHECK_INTERVAL_MS } from "../transport";

// Real grammY against local servers: the failure lived in how grammY itself
// talks to a dead relay, which a mocked client would not reproduce.
const TOKEN = "1:test";
/** Port 9 (discard) is closed: connections are refused at once. */
const DEAD = "http://127.0.0.1:9";

type FakeApi = { url: string; calls: string[]; server: Server; failSend: boolean };
let servers: FakeApi[] = [];

async function fakeTelegram(): Promise<FakeApi> {
  const api = { calls: [] as string[], failSend: false } as FakeApi;
  api.server = createServer((req, res) => {
    const method = req.url!.split("/").pop()!;
    api.calls.push(method);
    if (method === "sendMessage" && api.failSend) return void req.socket.destroy();
    res.setHeader("content-type", "application/json");
    const result =
      method === "getMe"
        ? { id: 1, is_bot: true, first_name: "Bot", username: "test_bot" }
        : { message_id: 1, date: 0, chat: { id: 5, type: "private" } };
    res.end(JSON.stringify({ ok: true, result }));
  });
  await new Promise<void>((resolve) => api.server.listen(0, "127.0.0.1", resolve));
  api.url = `http://127.0.0.1:${(api.server.address() as AddressInfo).port}`;
  servers.push(api);
  return api;
}

function makeBot(options: Parameters<typeof createBotTransport>[1]) {
  const transport = createBotTransport(TOKEN, options);
  const bot = new Bot(TOKEN, { client: transport.client });
  if (transport.transformer) bot.api.config.use(transport.transformer);
  return { bot, transport };
}

beforeEach(() => {
  vi.stubEnv("TELEGRAM_PROXY_URL", "");
  vi.stubEnv("TELEGRAM_API_ROOT", "");
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await Promise.all(
    servers.map(({ server }) => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    })
  );
  servers = [];
});

describe("createBotTransport", () => {
  it("goes straight to Telegram without probing when no relay is configured", async () => {
    const direct = await fakeTelegram();
    const { bot, transport } = makeBot({ directRoot: direct.url });

    await bot.init();

    expect(transport.transformer).toBeUndefined();
    expect(direct.calls).toEqual(["getMe"]);
  });

  it("starts and answers directly when the proxy is dead", async () => {
    vi.stubEnv("TELEGRAM_PROXY_URL", DEAD);
    const direct = await fakeTelegram();
    const { bot } = makeBot({ directRoot: direct.url });

    await bot.init();
    await bot.api.sendMessage(5, "hi");

    expect(direct.calls).toEqual(["getMe", "sendMessage"]);
    expect(console.warn).toHaveBeenCalledTimes(1);
  });

  it("starts and answers directly when the API root is dead", async () => {
    vi.stubEnv("TELEGRAM_API_ROOT", DEAD);
    const direct = await fakeTelegram();
    const { bot } = makeBot({ directRoot: direct.url });

    await bot.init();

    expect(direct.calls).toEqual(["getMe"]);
  });

  it("uses a live relay and leaves the direct path alone", async () => {
    const [relay, direct] = await Promise.all([fakeTelegram(), fakeTelegram()]);
    vi.stubEnv("TELEGRAM_API_ROOT", relay.url);
    const { bot } = makeBot({ directRoot: direct.url });

    await bot.api.sendMessage(5, "hi");

    expect(relay.calls).toEqual(["getMe", "sendMessage"]);
    expect(direct.calls).toEqual([]);
  });

  it("does not repeat a failed send, but re-checks the route for the next call", async () => {
    const [relay, direct] = await Promise.all([fakeTelegram(), fakeTelegram()]);
    vi.stubEnv("TELEGRAM_API_ROOT", relay.url);
    const { bot } = makeBot({ directRoot: direct.url });
    relay.failSend = true;

    await expect(bot.api.sendMessage(5, "hi")).rejects.toThrow();
    expect(relay.calls).toEqual(["getMe", "sendMessage"]);
    expect(direct.calls).toEqual([]);

    relay.failSend = false;
    await bot.api.sendMessage(5, "again");
    expect(relay.calls).toEqual(["getMe", "sendMessage", "getMe", "sendMessage"]);
  });

  it("returns to the relay once it is back", async () => {
    const [relay, direct] = await Promise.all([fakeTelegram(), fakeTelegram()]);
    const port = new URL(relay.url).port;
    vi.stubEnv("TELEGRAM_API_ROOT", relay.url);
    await new Promise((resolve) => relay.server.close(resolve));
    let time = 0;
    const { bot } = makeBot({ directRoot: direct.url, now: () => time });

    await bot.api.sendMessage(5, "one");
    expect(direct.calls).toEqual(["sendMessage"]);

    await new Promise<void>((resolve) => relay.server.listen(Number(port), "127.0.0.1", resolve));
    time = RECHECK_INTERVAL_MS;
    await bot.api.sendMessage(5, "two");
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalledTimes(2));
    await bot.api.sendMessage(5, "three");

    expect(relay.calls).toEqual(["getMe", "sendMessage"]);
  });
});
