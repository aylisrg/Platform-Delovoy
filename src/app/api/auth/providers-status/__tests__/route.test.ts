import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockLog, mockSendTelegramAlert, mockRedis, redisState } = vi.hoisted(() => {
  const mockLog = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    critical: vi.fn(),
  };
  const mockSendTelegramAlert = vi.fn().mockResolvedValue(true);
  const mockRedis = {
    set: vi.fn(),
  };
  const redisState = { available: true };
  return { mockLog, mockSendTelegramAlert, mockRedis, redisState };
});

vi.mock("@/lib/logger", () => ({ log: mockLog }));
vi.mock("@/lib/telegram-alert", () => ({ sendTelegramAlert: mockSendTelegramAlert }));
vi.mock("@/lib/redis", () => ({
  redis: mockRedis,
  get redisAvailable() {
    return redisState.available;
  },
}));

import { GET } from "../route";

const PROVIDER_ENV_KEYS = [
  "NEXT_PUBLIC_TELEGRAM_BOT_NAME",
  "TELEGRAM_BOT_USERNAME",
  "TELEGRAM_BOT_TOKEN",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  // Yandex/Google removed in Wave 1 of auth refactor (ADR 2026-04-27 §8) —
  // their flags are hard-coded to false in the route.
  "VK_CLIENT_ID",
  "VK_CLIENT_SECRET",
];

beforeEach(() => {
  vi.clearAllMocks();
  redisState.available = true;
  // Clear all provider env vars to start from a known state
  for (const key of PROVIDER_ENV_KEYS) vi.stubEnv(key, "");
  // No cooldown key set by default
  mockRedis.set.mockResolvedValue("OK");
});

describe("GET /api/auth/providers-status", () => {
  it("reports all providers unavailable when no env vars set", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.data).toEqual({
      telegram: false,
      email: false,
      yandex: false,
      google: false,
      vk: false,
    });
  });

  it("reports Telegram available with TELEGRAM_BOT_USERNAME (Wave 2) + token", async () => {
    vi.stubEnv("TELEGRAM_BOT_USERNAME", "DelovoyPark_bot");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:abc");
    const res = await GET();
    const body = await res.json();
    expect(body.data.telegram).toBe(true);
  });

  it("reports Telegram available via legacy NEXT_PUBLIC_TELEGRAM_BOT_NAME fallback", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEGRAM_BOT_NAME", "DelovoyBot");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:abc");
    const res = await GET();
    const body = await res.json();
    expect(body.data.telegram).toBe(true);
  });

  it("reports Telegram unavailable when only username present (no token)", async () => {
    vi.stubEnv("TELEGRAM_BOT_USERNAME", "DelovoyPark_bot");
    const res = await GET();
    const body = await res.json();
    expect(body.data.telegram).toBe(false);
  });

  it("triggers CRITICAL log + Telegram alert when Telegram misconfigured", async () => {
    const res = await GET();
    await res.json();
    expect(mockLog.critical).toHaveBeenCalledWith(
      "auth",
      expect.stringContaining("Telegram login provider"),
      expect.objectContaining({ missingEnv: expect.any(String) })
    );
    expect(mockSendTelegramAlert).toHaveBeenCalledWith(
      expect.stringContaining("Логин сломан")
    );
  });

  it("does not alert when Telegram is configured correctly", async () => {
    vi.stubEnv("TELEGRAM_BOT_USERNAME", "DelovoyPark_bot");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123:abc");
    await GET();
    expect(mockLog.critical).not.toHaveBeenCalled();
    expect(mockSendTelegramAlert).not.toHaveBeenCalled();
  });

  it("debounces repeat alerts via Redis cooldown key", async () => {
    mockRedis.set.mockResolvedValue(null); // NX: ключ уже стоит
    await GET();
    expect(mockLog.critical).not.toHaveBeenCalled();
    expect(mockSendTelegramAlert).not.toHaveBeenCalled();
  });

  it("sets Redis cooldown key after sending alert", async () => {
    await GET();
    expect(mockRedis.set).toHaveBeenCalledWith(
      "auth:alert:telegram-missing",
      "1",
      "EX",
      60 * 60,
      "NX"
    );
  });

  it("lists missing env vars in alert metadata", async () => {
    vi.stubEnv("TELEGRAM_BOT_USERNAME", "");
    vi.stubEnv("NEXT_PUBLIC_TELEGRAM_BOT_NAME", "");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "");
    await GET();
    const call = mockLog.critical.mock.calls[0];
    const metadata = call[2] as { missingEnv: string };
    expect(metadata.missingEnv).toContain("TELEGRAM_BOT_USERNAME");
    expect(metadata.missingEnv).toContain("TELEGRAM_BOT_TOKEN");
  });

  it("alerts without debounce when Redis unavailable", async () => {
    redisState.available = false;
    await GET();
    expect(mockLog.critical).toHaveBeenCalled();
    expect(mockSendTelegramAlert).toHaveBeenCalled();
    expect(mockRedis.set).not.toHaveBeenCalled();
  });

  it("сбой команды Redis не роняет ответ: без него вход по email прячется", async () => {
    vi.stubEnv("RESEND_API_KEY", "re_1");
    vi.stubEnv("RESEND_FROM_EMAIL", "a@example.com");
    mockRedis.set.mockRejectedValue(new Error("Stream isn't writeable"));
    const res = await GET();
    expect(res.status).toBe(200);
    expect((await res.json()).data.email).toBe(true);
  });
});
