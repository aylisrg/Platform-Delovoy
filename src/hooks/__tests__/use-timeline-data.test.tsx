// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useTimelineData } from "../use-timeline-data";

const ok = (data: unknown) => ({ ok: true, json: async () => ({ success: true, data }) }) as Response;

function setup(initialData: unknown = "день 26") {
  return renderHook(
    ({ data, date }: { data: unknown; date: string }) => useTimelineData("/api/x/timeline", data, date),
    { initialProps: { data: initialData, date: "2030-06-26" } },
  );
}

describe("useTimelineData", () => {
  beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
    history.replaceState(null, "", "/");
  });

  it("поздний ответ за прошлую дату не перетирает выбранную", async () => {
    const answers = new Map<string, (r: Response) => void>();
    vi.mocked(fetch).mockImplementation((url) => new Promise((resolve) => answers.set(String(url), resolve)));
    const { result } = setup();

    act(() => void result.current.load("2030-06-27"));
    expect(result.current.ready).toBe(false);
    act(() => void result.current.load("2030-06-28"));
    await act(async () => answers.get("/api/x/timeline?date=2030-06-28")!(ok("день 28")));
    await act(async () => answers.get("/api/x/timeline?date=2030-06-27")!(ok("день 27")));

    expect(result.current).toMatchObject({ date: "2030-06-28", data: "день 28", ready: true, loading: false });
  });

  it("ошибка сервера — loadError, а не брони прошлой даты под новой", async () => {
    vi.mocked(fetch).mockResolvedValue({ ok: false, json: async () => ({ success: false }) } as Response);
    const { result } = setup();

    await act(() => result.current.load("2030-06-27"));

    expect(result.current).toMatchObject({ date: "2030-06-27", loadError: true, ready: false, loading: false });
  });

  it("router.refresh() с той же датой обновляет данные без запроса", () => {
    const { result, rerender } = setup();
    rerender({ data: "день 26, подтверждено", date: "2030-06-26" });
    expect(result.current.data).toBe("день 26, подтверждено");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("router.refresh(), пока открыт другой день, перезагружает открытый день", async () => {
    vi.mocked(fetch).mockResolvedValue(ok("день 27"));
    const { result, rerender } = setup();
    await act(() => result.current.load("2030-06-27"));

    vi.mocked(fetch).mockResolvedValue(ok("день 27, свежий"));
    rerender({ data: "день 26, свежий", date: "2030-06-26" });

    await waitFor(() => expect(result.current.data).toBe("день 27, свежий"));
    expect(result.current.date).toBe("2030-06-27");
  });
});
