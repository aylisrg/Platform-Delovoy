import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockUndiciFetch = vi.fn();
const mockProxyAgent = vi.fn();
vi.mock("undici", () => ({
  fetch: mockUndiciFetch,
  ProxyAgent: mockProxyAgent,
}));

const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import { sendTelegramMessageOnce, telegramApi, getTelegramApiRoot, DEFAULT_TELEGRAM_API_ROOT } from "../client";

function jsonResponse(body: object, status = 200) {
  return { ok: status < 400, status, json: async () => body };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.TELEGRAM_BOT_TOKEN = "tkn";
  delete process.env.TELEGRAM_API_ROOT;
  delete process.env.TELEGRAM_PROXY_URL;
});

afterEach(() => {
  delete process.env.TELEGRAM_API_ROOT;
  delete process.env.TELEGRAM_PROXY_URL;
});

describe("getTelegramApiRoot", () => {
  it("defaults to api.telegram.org", () => {
    expect(getTelegramApiRoot()).toBe(DEFAULT_TELEGRAM_API_ROOT);
  });

  it("uses TELEGRAM_API_ROOT and strips trailing slashes", () => {
    process.env.TELEGRAM_API_ROOT = "https://relay.example.com//";
    expect(getTelegramApiRoot()).toBe("https://relay.example.com");
  });

  it("ignores empty TELEGRAM_API_ROOT", () => {
    process.env.TELEGRAM_API_ROOT = "  ";
    expect(getTelegramApiRoot()).toBe(DEFAULT_TELEGRAM_API_ROOT);
  });
});

describe("telegramApi", () => {
  it("POSTs JSON to the default root with a timeout signal", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, result: { message_id: 5 } }));

    const res = await telegramApi<{ message_id: number }>("sendMessage", { chat_id: "1", text: "hi" });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetch.mock.calls[0];
    expect(url).toBe("https://api.telegram.org/bottkn/sendMessage");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(init.body)).toEqual({ chat_id: "1", text: "hi" });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(res).toEqual({ ok: true, result: { message_id: 5 }, status: 200 });
  });

  it("targets TELEGRAM_API_ROOT when set", async () => {
    process.env.TELEGRAM_API_ROOT = "https://relay.example.com/";
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, result: true }));

    await telegramApi("getMe");

    expect(mockFetch.mock.calls[0][0]).toBe("https://relay.example.com/bottkn/getMe");
  });

  it("maps Telegram API errors with description, 400 is not retryable", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: false, description: "Bad Request: chat not found" }, 400));

    const res = await telegramApi("sendMessage", { chat_id: "x" });

    expect(res).toEqual({
      ok: false,
      description: "Bad Request: chat not found",
      status: 400,
      retryable: false,
      transportError: false,
    });
  });

  it.each([429, 500, 503])("marks HTTP %s retryable", async (status) => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: false, description: "err" }, status));

    const res = await telegramApi("sendMessage", {});

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.retryable).toBe(true);
  });

  it("tolerates responses without json() (legacy mock shape)", async () => {
    mockFetch.mockResolvedValue({ ok: true });

    const res = await telegramApi("sendMessage", {});

    expect(res.ok).toBe(true);
  });

  it("falls back to HTTP status when json() throws", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("not json");
      },
    });

    const res = await telegramApi("sendMessage", {});

    expect(res).toEqual({
      ok: false,
      description: "HTTP 502",
      status: 502,
      retryable: true,
      transportError: false,
    });
  });

  it("returns a retryable transport error when fetch rejects", async () => {
    const err = new TypeError("fetch failed");
    (err as Error & { cause?: object }).cause = { code: "ETIMEDOUT" };
    mockFetch.mockRejectedValue(err);

    const res = await telegramApi("sendMessage", {});

    expect(res).toEqual({
      ok: false,
      description: "fetch failed (ETIMEDOUT)",
      retryable: true,
      transportError: true,
    });
  });

  it("describes timeouts readably", async () => {
    const err = new DOMException("The operation was aborted due to timeout", "TimeoutError");
    mockFetch.mockRejectedValue(err);

    const res = await telegramApi("sendMessage", {}, { timeoutMs: 5000 });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.transportError).toBe(true);
      expect(res.description).toContain("Timeout after 5000ms");
      expect(res.description).not.toContain("tkn");
    }
  });

  it("sends FormData as-is without a JSON content type", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, result: true }));
    const form = new FormData();
    form.append("chat_id", "1");

    await telegramApi("sendPhoto", form);

    const [, init] = mockFetch.mock.calls[0];
    expect(init.body).toBe(form);
    expect(init.headers).toBeUndefined();
  });

  it("fails fast without a token and never calls fetch", async () => {
    delete process.env.TELEGRAM_BOT_TOKEN;

    const res = await telegramApi("sendMessage", {});

    expect(mockFetch).not.toHaveBeenCalled();
    expect(res).toEqual({
      ok: false,
      description: "TELEGRAM_BOT_TOKEN not set",
      retryable: false,
      transportError: false,
    });
  });

  it("prefers an explicit botToken over the env token", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, result: true }));

    await telegramApi("getMe", {}, { botToken: "other" });

    expect(mockFetch.mock.calls[0][0]).toBe("https://api.telegram.org/botother/getMe");
  });

  it("routes through undici ProxyAgent when TELEGRAM_PROXY_URL is set", async () => {
    process.env.TELEGRAM_PROXY_URL = "http://proxy.local:3128";
    mockUndiciFetch.mockResolvedValue(jsonResponse({ ok: true, result: true }));

    const res = await telegramApi("sendMessage", { chat_id: "1" });

    expect(res.ok).toBe(true);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockProxyAgent).toHaveBeenCalledWith("http://proxy.local:3128");
    const [url, init] = mockUndiciFetch.mock.calls[0];
    expect(url).toBe("https://api.telegram.org/bottkn/sendMessage");
    expect(init.dispatcher).toBeInstanceOf(mockProxyAgent);
  });

  it("does not touch undici without TELEGRAM_PROXY_URL", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, result: true }));

    await telegramApi("sendMessage", {});

    expect(mockUndiciFetch).not.toHaveBeenCalled();
    expect(mockProxyAgent).not.toHaveBeenCalled();
  });
});

describe("telegramApi — transport failover", () => {
  it("does not retry an ambiguous financial send when fallback is disabled", async () => {
    process.env.TELEGRAM_API_ROOT = "https://relay.example.com";
    mockFetch.mockRejectedValue(new DOMException("timeout", "TimeoutError"));
    const result = await telegramApi("sendMessage", { chat_id: "1", text: "report" }, { allowFallback: false });
    expect(result.ok).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  const transportErr = () => {
    const err = new TypeError("fetch failed");
    (err as Error & { cause?: object }).cause = { code: "ETIMEDOUT" };
    return err;
  };

  it("falls back to direct api.telegram.org when the proxy transport dies", async () => {
    process.env.TELEGRAM_PROXY_URL = "http://proxy.local:3128";
    mockUndiciFetch.mockRejectedValue(transportErr());
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, result: { id: 1 } }));

    const res = await telegramApi("sendMessage", { chat_id: "1" });

    expect(res.ok).toBe(true);
    expect(mockUndiciFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][0]).toBe("https://api.telegram.org/bottkn/sendMessage");
  });

  it("falls back to the default root when a custom TELEGRAM_API_ROOT dies", async () => {
    process.env.TELEGRAM_API_ROOT = "https://relay.example.com";
    mockFetch
      .mockRejectedValueOnce(transportErr())
      .mockResolvedValueOnce(jsonResponse({ ok: true, result: true }));

    const res = await telegramApi("getMe");

    expect(res.ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0][0]).toBe("https://relay.example.com/bottkn/getMe");
    expect(mockFetch.mock.calls[1][0]).toBe("https://api.telegram.org/bottkn/getMe");
  });

  it("reports both failures when configured transport and direct both die", async () => {
    process.env.TELEGRAM_PROXY_URL = "http://proxy.local:3128";
    mockUndiciFetch.mockRejectedValue(transportErr());
    mockFetch.mockRejectedValue(transportErr());

    const res = await telegramApi("sendMessage", {});

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.transportError).toBe(true);
      expect(res.retryable).toBe(true);
      expect(res.description).toContain("configured:");
      expect(res.description).toContain("direct:");
    }
  });

  it("does NOT fall back on Telegram API-level errors (only transport errors)", async () => {
    process.env.TELEGRAM_PROXY_URL = "http://proxy.local:3128";
    mockUndiciFetch.mockResolvedValue(jsonResponse({ ok: false, description: "Unauthorized" }, 401));

    const res = await telegramApi("getMe");

    expect(res.ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
    if (!res.ok) expect(res.transportError).toBe(false);
  });

  it("makes no second attempt without a custom transport", async () => {
    mockFetch.mockRejectedValue(transportErr());

    const res = await telegramApi("sendMessage", {});

    expect(res.ok).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe("sendTelegramMessageOnce", () => {
  const bot = jsonResponse({ ok: true, result: { id: 1, is_bot: true } });
  const payload = { chat_id: "1", text: "report" };

  it("uses a healthy direct connection after a failed proxy probe, with a full send timeout", async () => {
    process.env.TELEGRAM_PROXY_URL = "http://proxy.example:3128";
    mockUndiciFetch.mockRejectedValueOnce(new Error("proxy down"));
    mockFetch.mockResolvedValueOnce(bot).mockResolvedValueOnce(jsonResponse({ ok: true, result: { message_id: 7 } }));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    try {
      expect(await sendTelegramMessageOnce(payload)).toMatchObject({ ok: true, result: { message_id: 7 } });
      expect(mockUndiciFetch.mock.calls.map(([url]) => url.split("/").pop())).toEqual(["getMe"]);
      expect(mockFetch.mock.calls.map(([url]) => url.split("/").pop())).toEqual(["getMe", "sendMessage"]);
      expect(timeout).toHaveBeenLastCalledWith(15000);
      expect(mockFetch.mock.calls[1][1].redirect).toBe("error");
    } finally { timeout.mockRestore(); }
  });

  it("treats a malformed HTTP 200 after submission as unknown", async () => {
    mockFetch.mockResolvedValueOnce(bot).mockResolvedValueOnce(jsonResponse({}));
    const result = await sendTelegramMessageOnce(payload);
    expect(result).toMatchObject({ ok: false, status: 200, transportError: true });
    expect(result).not.toHaveProperty("notSubmitted");
  });

  it("submits no content if neither route proves that it can reach the Bot API", async () => {
    process.env.TELEGRAM_API_ROOT = "https://relay.example.com";
    mockFetch.mockResolvedValueOnce(jsonResponse({})).mockRejectedValueOnce(new Error("offline"));
    expect(await sendTelegramMessageOnce(payload)).toMatchObject({ ok: false, notSubmitted: true });
    expect(mockFetch.mock.calls.map(([url, init]) => [url.split("/").pop(), init.body])).toEqual([["getMe", "{}"], ["getMe", "{}"]]);
  });

  it.each([
    [Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }), true],
    [new DOMException("timeout", "TimeoutError"), undefined],
    [Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }), undefined],
  ])("never replays a send and distinguishes a proven connection failure", async (failure, notSubmitted) => {
    process.env.TELEGRAM_API_ROOT = "https://relay.example.com";
    mockFetch.mockResolvedValueOnce(bot).mockRejectedValueOnce(failure);
    const result = await sendTelegramMessageOnce(payload);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.notSubmitted).toBe(notSubmitted);
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual(["https://relay.example.com/bottkn/getMe", "https://relay.example.com/bottkn/sendMessage"]);
  });
});
