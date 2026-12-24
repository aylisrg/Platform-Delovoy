import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getYandexDirectStats, getYandexMetrikaStats } from "../yandex";

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("YANDEX_OAUTH_TOKEN", "t");
  vi.stubEnv("YANDEX_DIRECT_CLIENT_LOGIN", "l");
  vi.stubEnv("YANDEX_METRIKA_COUNTER_ID", "1");
  fetchMock.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("getYandexDirectStats", () => {
  it("разбирает готовый отчёт", async () => {
    fetchMock.mockResolvedValue(new Response("100\t10\t500.5\t10.0\n"));
    const stats = await getYandexDirectStats("2026-12-01", "2026-12-02");
    expect(stats).toEqual({ impressions: 100, clicks: 10, cost: 500.5, ctr: 10, configured: true });
  });

  it.each([201, 202, 500])("ответ %s — нет данных, а не нулевой расход", async (status) => {
    fetchMock.mockResolvedValue(new Response("", { status }));
    expect(await getYandexDirectStats("2026-12-01", "2026-12-02")).toMatchObject({ configured: true, failed: true });
  });

  it("обрыв связи — тоже нет данных", async () => {
    fetchMock.mockRejectedValue(new Error("timeout"));
    expect((await getYandexDirectStats("2026-12-01", "2026-12-02")).failed).toBe(true);
    expect((await getYandexMetrikaStats("2026-12-01", "2026-12-02")).failed).toBe(true);
  });
});
