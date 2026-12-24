import { describe, it, expect, vi, beforeEach } from "vitest";

const { mockCanSend, mockGenerate, mockSendEmail, mockTakeAttempt } = vi.hoisted(() => ({
  mockTakeAttempt: vi.fn(),
  mockCanSend: vi.fn(),
  mockGenerate: vi.fn(),
  mockSendEmail: vi.fn(),
}));

vi.mock("@/modules/auth/email-magic-link.service", () => ({
  canSendMagicLink: mockCanSend,
  generateAndStoreMagicLink: mockGenerate,
  sendMagicLinkEmail: mockSendEmail,
}));

vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  takeAttempt: mockTakeAttempt,
}));

import { POST } from "../route";

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXTAUTH_URL", "https://example.test");
  mockCanSend.mockResolvedValue(true);
  mockTakeAttempt.mockResolvedValue({ allowed: true });
  mockGenerate.mockResolvedValue("tok");
  mockSendEmail.mockResolvedValue(undefined);
});

function post(body: unknown): Request {
  return new Request("https://example.test/api/auth/email/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Третий аргумент generateAndStoreMagicLink — нормализованный адрес возврата. */
function storedCallbackUrl(): unknown {
  return mockGenerate.mock.calls.at(-1)?.[2];
}

describe("POST /api/auth/email/send", () => {
  it("happy path: письмо уходит, ответ не раскрывает существование аккаунта", async () => {
    const res = await POST(post({ email: "u@e.com" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toEqual({ success: true, data: { sent: true } });
    expect(mockSendEmail).toHaveBeenCalledWith("u@e.com", "tok");
  });

  it("невалидный email → 422, письмо не уходит", async () => {
    const res = await POST(post({ email: "не-email" }));

    expect(res.status).toBe(422);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("кулдаун → 429, письмо не уходит", async () => {
    mockCanSend.mockResolvedValue(false);

    const res = await POST(post({ email: "u@e.com" }));

    expect(res.status).toBe(429);
    expect(mockSendEmail).not.toHaveBeenCalled();
  });
});

/**
 * Адрес возврата (PR #916). Значение приходит из query-строки страницы входа,
 * то есть от того, кто прислал ссылку. Нормализуем ДО записи в Redis: иначе
 * письмо стало бы инструментом увода пользователя на чужой домен сразу после
 * успешного входа.
 */
describe("POST /api/auth/email/send — адрес возврата", () => {
  it("свой путь сохраняется как есть", async () => {
    await POST(post({ email: "u@e.com", callbackUrl: "/for-team" }));

    expect(storedCallbackUrl()).toBe("/for-team");
  });

  it("абсолютный URL своего origin схлопывается до пути", async () => {
    await POST(
      post({ email: "u@e.com", callbackUrl: "https://example.test/admin/cafe" }),
    );

    expect(storedCallbackUrl()).toBe("/admin/cafe");
  });

  it.each(["//evil.com", "/\\evil.com", "https://evil.com/phish", "javascript:alert(1)"])(
    "чужой адрес %s до Redis не доезжает",
    async (evil) => {
      await POST(post({ email: "u@e.com", callbackUrl: evil }));

      expect(storedCallbackUrl()).toBeNull();
      // Вход при этом не ломается — письмо всё равно отправлено.
      expect(mockSendEmail).toHaveBeenCalled();
    },
  );

  it("без адреса передаётся null, поведение прежнее", async () => {
    await POST(post({ email: "u@e.com" }));

    expect(storedCallbackUrl()).toBeNull();
  });

  it("слишком длинное значение отсекается схемой до обработки", async () => {
    const res = await POST(
      post({ email: "u@e.com", callbackUrl: "/" + "a".repeat(2048) }),
    );

    expect(res.status).toBe(422);
    expect(mockGenerate).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/email/send — лимит писем", () => {
  it("лимит исчерпан → 429 с понятным сроком, письмо не уходит", async () => {
    mockTakeAttempt.mockResolvedValue({ allowed: false, retryAfterSeconds: 200 });

    const res = await POST(post({ email: "u@e.com" }));
    const body = await res.json();

    expect(res.status).toBe(429);
    expect(body.error.message).toContain("через 4 мин.");
    expect(mockGenerate).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("считает по паре IP+email, по IP и по email; IP — доверенный, email — нормализованный", async () => {
    const req = post({ email: "U@E.com" });
    req.headers.set("x-real-ip", "5.5.5.5");
    req.headers.set("x-forwarded-for", "6.6.6.6");
    await POST(req);

    const tiers = mockTakeAttempt.mock.calls[0][1] as Array<{ name: string; subject: string }>;
    expect(tiers.map((t) => [t.name, t.subject])).toEqual([
      ["ip-email", "5.5.5.5|u@e.com"],
      ["ip", "5.5.5.5"],
      ["email", "u@e.com"],
    ]);
  });
});

/**
 * Пароль из запроса ссылки применяется только в том браузере, где его ввели:
 * nonce уходит httpOnly-cookie, в Redis — только его отпечаток.
 */
describe("POST /api/auth/email/send — привязка пароля к браузеру", () => {
  it("с паролем ставит httpOnly-cookie с тем же nonce, что ушёл в сервис", async () => {
    const res = await POST(post({ email: "u@e.com", password: "secret-password" }));

    const nonce = mockGenerate.mock.calls[0][3];
    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
    const cookie = res.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`magic_link_browser=${nonce}`);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Secure/i);
    expect(cookie).toMatch(/SameSite=lax/i);
    expect(JSON.stringify(await res.json())).not.toContain(nonce);
  });

  it("без пароля cookie не ставится", async () => {
    const res = await POST(post({ email: "u@e.com" }));
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(mockGenerate.mock.calls[0][3]).toBeUndefined();
  });

  it("форма с чужого сайта (не JSON) отклоняется и cookie не ставит", async () => {
    const res = await POST(
      new Request("https://example.test/api/auth/email/send", {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: JSON.stringify({ email: "u@e.com", password: "attacker-password" }),
      }),
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(mockGenerate).not.toHaveBeenCalled();
  });
});
