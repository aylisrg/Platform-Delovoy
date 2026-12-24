import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/redis", () => ({
  redis: { publish: vi.fn() },
  redisAvailable: true,
  redisRetryStrategy: () => null,
}));

// Тот же класс, что redis-bus достаёт через require: подменяем только сеть.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Redis = require("ioredis");

type Client = { status: string; emit: (event: string, ...args: unknown[]) => boolean };
let client: Client;
const subscribed: string[][] = [];
const unsubscribed: string[][] = [];

function connecting(self: Client) {
  self.status = "connecting";
  client = self;
}

function becomeReady() {
  client.status = "ready";
  client.emit("ready");
}

beforeEach(() => {
  vi.resetModules();
  subscribed.length = 0;
  unsubscribed.length = 0;
  vi.spyOn(Redis.prototype, "connect").mockImplementation(async function (this: Client) {
    connecting(this);
  });
  vi.spyOn(Redis.prototype, "subscribe").mockImplementation(async function (this: Client, ...channels) {
    if (this.status !== "ready") throw new Error("Stream isn't writeable");
    subscribed.push(channels as string[]);
  });
  vi.spyOn(Redis.prototype, "unsubscribe").mockImplementation(async (...channels) => {
    unsubscribed.push(channels as string[]);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("subscribe — соединение подписчика", () => {
  it("каналы, открытые до готовности соединения, подписываются на ready и получают события", async () => {
    const { subscribe } = await import("../redis-bus");
    const first = vi.fn();
    const second = vi.fn();
    subscribe("chat:1", first);
    subscribe("chat:1", second);
    expect(subscribed).toEqual([]);

    becomeReady();
    expect(subscribed).toEqual([["chat:1"]]);
    client.emit("message", "chat:1", JSON.stringify({ type: "ping" }));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("после обрыва восстанавливаются только ещё открытые каналы", async () => {
    const { subscribe } = await import("../redis-bus");
    subscribe("chat:1", vi.fn());
    const close2 = subscribe("chat:2", vi.fn());
    becomeReady();
    subscribed.length = 0;

    client.status = "reconnecting";
    close2();
    subscribe("chat:3", vi.fn());
    expect(subscribed).toEqual([]);

    becomeReady();
    expect(subscribed).toEqual([["chat:1", "chat:3"]]);
  });

  it("на готовом соединении подписка и отписка уходят сразу", async () => {
    const { subscribe } = await import("../redis-bus");
    subscribe("chat:1", vi.fn());
    becomeReady();
    const close = subscribe("chat:2", vi.fn());
    expect(subscribed.at(-1)).toEqual(["chat:2"]);
    close();
    expect(unsubscribed).toEqual([["chat:2"]]);
  });
});
