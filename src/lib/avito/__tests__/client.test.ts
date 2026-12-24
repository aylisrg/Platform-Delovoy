import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redisMock = vi.hoisted(() => ({ get: vi.fn(), setex: vi.fn(), del: vi.fn() }));
vi.mock("@/lib/redis", () => ({ redis: redisMock, redisAvailable: true }));

import { avitoFetch } from "../client";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("AVITO_CLIENT_ID", "id");
  vi.stubEnv("AVITO_CLIENT_SECRET", "secret");
  redisMock.get.mockResolvedValue("cached-token");
  redisMock.del.mockResolvedValue(1);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("avitoFetch", () => {
  it("ограничивает запрос по времени", async () => {
    fetchMock.mockResolvedValue(Response.json({ ok: 1 }));
    await avitoFetch("/x");
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });

  it("на 401 выбрасывает токен из кэша", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 401 }));
    await expect(avitoFetch("/x")).rejects.toMatchObject({ status: 401 });
    expect(redisMock.del).toHaveBeenCalledWith("avito:access_token");
  });
});
