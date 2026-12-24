import { describe, it, expect, vi, beforeEach } from "vitest";

// --- Hoisted mocks (vi.mock factories are hoisted, so vars must be too) ---

const { mockVerificationToken, mockUser, mockRedis, redisState } = vi.hoisted(() => {
  const mockVerificationToken = {
    deleteMany: vi.fn(),
    create: vi.fn(),
    findFirst: vi.fn(),
  };
  const mockUser = {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  };
  const mockRedis = {
    get: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
    getdel: vi.fn(),
  };
  const redisState = { available: true };
  return { mockVerificationToken, mockUser, mockRedis, redisState };
});

vi.mock("@/lib/db", () => ({
  prisma: {
    verificationToken: mockVerificationToken,
    user: mockUser,
  },
}));

vi.mock("@/lib/redis", () => ({
  redis: mockRedis,
  get redisAvailable() {
    return redisState.available;
  },
}));

vi.mock("@/modules/notifications/channels/email", () => ({
  sendTransactionalEmail: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock("bcryptjs", () => ({
  default: {
    hash: vi.fn().mockResolvedValue("hashed-password"),
    compare: vi.fn(),
  },
}));

// Mock crypto.randomBytes to produce deterministic token
vi.mock("crypto", async (importOriginal) => {
  const original = await importOriginal<typeof import("crypto")>();
  return {
    ...original,
    default: {
      ...original,
      randomBytes: vi.fn(() => Buffer.from("a".repeat(32))),
    },
  };
});

import {
  canSendMagicLink,
  generateAndStoreMagicLink,
  sendMagicLinkEmail,
  verifyMagicLink,
  generateSignInNonce,
  consumeSignInNonce,
} from "../email-magic-link.service";
import { bindPasswordHash } from "../magic-link-browser";
import { sendTransactionalEmail } from "@/modules/notifications/channels/email";

beforeEach(() => {
  vi.clearAllMocks();
  redisState.available = true;
});

// --- canSendMagicLink ---

describe("canSendMagicLink", () => {
  it("returns true when no cooldown key in Redis", async () => {
    mockRedis.get.mockResolvedValue(null);
    const result = await canSendMagicLink("user@example.com");
    expect(result).toBe(true);
  });

  it("returns false when cooldown key exists", async () => {
    mockRedis.get.mockResolvedValue("1");
    const result = await canSendMagicLink("user@example.com");
    expect(result).toBe(false);
  });

  it("normalizes email before checking", async () => {
    mockRedis.get.mockResolvedValue(null);
    await canSendMagicLink("  USER@Example.COM  ");
    expect(mockRedis.get).toHaveBeenCalledWith(
      expect.stringContaining("user@example.com")
    );
  });

  it("falls back to DB token lookup when Redis unavailable — blocks within cooldown", async () => {
    redisState.available = false;
    mockVerificationToken.findFirst.mockResolvedValue({ token: "recent" });
    const result = await canSendMagicLink("user@example.com");
    expect(result).toBe(false);
    expect(mockRedis.get).not.toHaveBeenCalled();
    expect(mockVerificationToken.findFirst).toHaveBeenCalledWith({
      where: {
        identifier: "user@example.com",
        expires: { gt: expect.any(Date) },
      },
      select: { token: true },
    });
  });

  it("falls back to DB token lookup when Redis unavailable — allows when no recent token", async () => {
    redisState.available = false;
    mockVerificationToken.findFirst.mockResolvedValue(null);
    const result = await canSendMagicLink("user@example.com");
    expect(result).toBe(true);
  });

  it("DB fallback uses correct cooldown cutoff (~14 min in future)", async () => {
    redisState.available = false;
    mockVerificationToken.findFirst.mockResolvedValue(null);
    const before = Date.now();
    await canSendMagicLink("user@example.com");
    const call = mockVerificationToken.findFirst.mock.calls[0][0];
    const cutoff: Date = call.where.expires.gt;
    const diffMs = cutoff.getTime() - before;
    // 14 minutes = token TTL (15m) - cooldown (1m)
    expect(diffMs).toBeGreaterThanOrEqual(13 * 60 * 1000);
    expect(diffMs).toBeLessThanOrEqual(15 * 60 * 1000);
  });
});

// --- generateAndStoreMagicLink ---

describe("generateAndStoreMagicLink", () => {
  beforeEach(() => {
    mockVerificationToken.deleteMany.mockResolvedValue({ count: 0 });
    mockVerificationToken.create.mockResolvedValue({});
    mockRedis.set.mockResolvedValue("OK");
  });

  it("deletes existing tokens before creating", async () => {
    await generateAndStoreMagicLink("test@example.com");
    expect(mockVerificationToken.deleteMany).toHaveBeenCalledWith({
      where: { identifier: "test@example.com" },
    });
  });

  it("creates a new VerificationToken with correct fields", async () => {
    await generateAndStoreMagicLink("test@example.com");
    expect(mockVerificationToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        identifier: "test@example.com",
        token: expect.any(String),
        expires: expect.any(Date),
      }),
    });
  });

  it("expires in ~15 minutes", async () => {
    const before = Date.now();
    await generateAndStoreMagicLink("test@example.com");
    const call = mockVerificationToken.create.mock.calls[0][0];
    const expires: Date = call.data.expires;
    const diffMs = expires.getTime() - before;
    expect(diffMs).toBeGreaterThanOrEqual(14 * 60 * 1000);
    expect(diffMs).toBeLessThanOrEqual(16 * 60 * 1000);
  });

  it("stores password hash in Redis bound to the requesting browser", async () => {
    await generateAndStoreMagicLink("test@example.com", "mypassword", null, "browser-nonce");
    expect(mockRedis.set).toHaveBeenCalledWith(
      expect.stringContaining("magic-link:pw:"),
      bindPasswordHash("hashed-password", "browser-nonce"),
      "EX",
      expect.any(Number)
    );
    // Сам nonce остаётся только в cookie: чтения Redis не хватит, чтобы применить пароль.
    expect(JSON.stringify(mockRedis.set.mock.calls)).not.toContain("browser-nonce");
  });

  it("does not store a password that is not bound to a browser", async () => {
    await generateAndStoreMagicLink("test@example.com", "mypassword");
    expect(
      mockRedis.set.mock.calls.some((c) => String(c[0]).includes("magic-link:pw:"))
    ).toBe(false);
  });

  it("does not store password hash when no password", async () => {
    await generateAndStoreMagicLink("test@example.com");
    const pwCall = mockRedis.set.mock.calls.find((c) =>
      String(c[0]).includes("magic-link:pw:")
    );
    expect(pwCall).toBeUndefined();
  });

  it("sets cooldown in Redis", async () => {
    await generateAndStoreMagicLink("test@example.com");
    expect(mockRedis.set).toHaveBeenCalledWith(
      expect.stringContaining("magic-link:cooldown:"),
      "1",
      "EX",
      60
    );
  });

  it("normalizes email to lowercase", async () => {
    await generateAndStoreMagicLink("UPPER@Example.COM");
    expect(mockVerificationToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        identifier: "upper@example.com",
      }),
    });
  });
});

// --- sendMagicLinkEmail ---

describe("sendMagicLinkEmail", () => {
  it("calls sendTransactionalEmail with correct recipient and subject", async () => {
    await sendMagicLinkEmail("user@example.com", "abc123token");
    expect(sendTransactionalEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "user@example.com",
        subject: expect.stringContaining("Деловой Парк"),
        html: expect.stringContaining("abc123token"),
      })
    );
  });

  it("throws EMAIL_SEND_FAILED when email send fails", async () => {
    vi.mocked(sendTransactionalEmail).mockResolvedValueOnce({
      success: false,
      error: "API error",
    });
    await expect(
      sendMagicLinkEmail("user@example.com", "token")
    ).rejects.toThrow("EMAIL_SEND_FAILED");
  });

  it("includes the token in the magic link URL", async () => {
    const token = "my-unique-token-123";
    await sendMagicLinkEmail("user@example.com", token);
    const call = vi.mocked(sendTransactionalEmail).mock.calls[0][0];
    expect(call.html).toContain(token);
    expect(call.text).toContain(token);
  });
});

// --- verifyMagicLink ---

describe("verifyMagicLink", () => {
  const validRecord = {
    identifier: "user@example.com",
    token: "valid-token",
    expires: new Date(Date.now() + 10 * 60 * 1000), // 10 min in future
  };

  const existingUser = {
    id: "user-1",
    email: "user@example.com",
    emailVerified: null,
    passwordHash: null,
  };

  beforeEach(() => {
    mockVerificationToken.findFirst.mockResolvedValue(validRecord);
    mockVerificationToken.deleteMany.mockResolvedValue({ count: 1 });
    mockUser.findUnique.mockResolvedValue(null);
    mockUser.create.mockResolvedValue({ id: "new-user-1", email: "user@example.com" });
    mockUser.update.mockResolvedValue(existingUser);
    mockRedis.get.mockResolvedValue(null);
    mockRedis.del.mockResolvedValue(1);
  });

  it("throws TOKEN_INVALID when token not found", async () => {
    mockVerificationToken.findFirst.mockResolvedValue(null);
    await expect(
      verifyMagicLink("bad-token", "user@example.com")
    ).rejects.toThrow("TOKEN_INVALID");
  });

  it("throws TOKEN_EXPIRED when token is past expires", async () => {
    mockVerificationToken.findFirst.mockResolvedValue({
      ...validRecord,
      expires: new Date(Date.now() - 1000), // 1 second in past
    });
    await expect(
      verifyMagicLink("valid-token", "user@example.com")
    ).rejects.toThrow("TOKEN_EXPIRED");
  });

  it("deletes token after successful verification (one-time use)", async () => {
    await verifyMagicLink("valid-token", "user@example.com");
    expect(mockVerificationToken.deleteMany).toHaveBeenCalledWith({
      where: { identifier: "user@example.com", token: "valid-token" },
    });
  });

  it("creates new user when user does not exist", async () => {
    mockUser.findUnique.mockResolvedValue(null);
    const result = await verifyMagicLink("valid-token", "user@example.com");
    expect(mockUser.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        email: "user@example.com",
        role: "USER",
        emailVerified: expect.any(Date),
      }),
    });
    expect(result.isNewUser).toBe(true);
  });

  it("creates new user with passwordHash when the link is opened in the same browser", async () => {
    mockRedis.get.mockResolvedValue(bindPasswordHash("stored-hash", "browser-nonce"));
    await verifyMagicLink("valid-token", "user@example.com", "browser-nonce");
    expect(mockUser.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        passwordHash: "stored-hash",
      }),
    });
    expect(mockRedis.del).toHaveBeenCalledWith("magic-link:pw:valid-token");
  });

  // Посторонний запрашивает ссылку на чужой email со СВОИМ паролем; владелец
  // ящика открывает её у себя. Адрес подтверждён, а пароль — нет: раньше
  // посторонний после этого входил в аккаунт жертвы по email и паролю.
  it.each([
    ["без cookie", undefined],
    ["с cookie другого браузера", "victim-nonce"],
  ])("чужой пароль не попадает в аккаунт: ссылка открыта %s", async (_label, nonce) => {
    mockRedis.get.mockResolvedValue(bindPasswordHash("attacker-hash", "attacker-nonce"));

    const result = await verifyMagicLink("valid-token", "user@example.com", nonce);

    expect(result.isNewUser).toBe(true);
    expect(JSON.stringify(mockUser.create.mock.calls)).not.toContain("attacker-hash");
    expect(mockRedis.del).toHaveBeenCalledWith("magic-link:pw:valid-token");
  });

  it("запись прошлого релиза (голый хэш без браузера) пароль не задаёт", async () => {
    mockRedis.get.mockResolvedValue("stored-hash");
    await verifyMagicLink("valid-token", "user@example.com", "browser-nonce");
    expect(JSON.stringify(mockUser.create.mock.calls)).not.toContain("stored-hash");
  });

  it("logs in existing user without overwriting passwordHash", async () => {
    const userWithPassword = {
      ...existingUser,
      id: "existing-1",
      emailVerified: new Date(),
      passwordHash: "existing-hash",
    };
    mockUser.findUnique.mockResolvedValue(userWithPassword);

    const result = await verifyMagicLink("valid-token", "user@example.com");
    expect(mockUser.create).not.toHaveBeenCalled();
    expect(result.isNewUser).toBe(false);
    expect(result.userId).toBe("existing-1");
  });

  it("marks emailVerified for existing unverified user", async () => {
    mockUser.findUnique.mockResolvedValue({ ...existingUser, id: "existing-1" });
    await verifyMagicLink("valid-token", "user@example.com");
    expect(mockUser.update).toHaveBeenCalledWith({
      where: { id: "existing-1" },
      data: { emailVerified: expect.any(Date) },
    });
  });

  it("normalizes email before lookup", async () => {
    await verifyMagicLink("valid-token", "  USER@Example.COM  ");
    expect(mockVerificationToken.findFirst).toHaveBeenCalledWith({
      where: { token: "valid-token", identifier: "user@example.com" },
    });
  });
});

// --- generateSignInNonce / consumeSignInNonce ---
//
// These two functions implement the security fix: instead of redirecting
// the verified user to /auth/signin?magic=<userId> (where any cuid leak
// = full account takeover), the verify-email handler stores a one-time
// nonce in Redis pointing at the userId. The Credentials("magic-link")
// authorize() consumes the nonce atomically (GETDEL) and only then
// resolves the user.

describe("generateSignInNonce", () => {
  beforeEach(() => {
    mockRedis.set.mockResolvedValue("OK");
  });

  it("stores userId in Redis under magic-link:signin: prefix with 5 min TTL", async () => {
    await generateSignInNonce("user-123");
    expect(mockRedis.set).toHaveBeenCalledWith(
      expect.stringContaining("magic-link:signin:"),
      "user-123",
      "EX",
      5 * 60
    );
  });

  it("returns a hex string of 64 chars (32 random bytes)", async () => {
    const nonce = await generateSignInNonce("user-123");
    // crypto mock returns Buffer of 32 'a' bytes -> 64 hex chars of '61'
    expect(nonce).toMatch(/^[0-9a-f]{64}$/);
  });

  it("throws REDIS_UNAVAILABLE when Redis is down (fail-closed)", async () => {
    redisState.available = false;
    await expect(generateSignInNonce("user-123")).rejects.toThrow(
      "REDIS_UNAVAILABLE"
    );
    expect(mockRedis.set).not.toHaveBeenCalled();
  });
});

describe("consumeSignInNonce", () => {
  it("returns userId and atomically deletes the nonce", async () => {
    mockRedis.getdel.mockResolvedValue("user-456");
    const result = await consumeSignInNonce("some-nonce");
    expect(result).toBe("user-456");
    expect(mockRedis.getdel).toHaveBeenCalledWith(
      "magic-link:signin:some-nonce"
    );
  });

  it("returns null when nonce is unknown", async () => {
    mockRedis.getdel.mockResolvedValue(null);
    const result = await consumeSignInNonce("missing-nonce");
    expect(result).toBeNull();
  });

  it("returns null when Redis is unavailable (fail-closed)", async () => {
    redisState.available = false;
    const result = await consumeSignInNonce("some-nonce");
    expect(result).toBeNull();
    expect(mockRedis.getdel).not.toHaveBeenCalled();
  });

  it("returns null for empty or non-string nonce without touching Redis", async () => {
    expect(await consumeSignInNonce("")).toBeNull();
    expect(mockRedis.getdel).not.toHaveBeenCalled();
  });

  it("a single nonce can only be consumed once (replay protection)", async () => {
    // First call: nonce valid, returns userId
    mockRedis.getdel.mockResolvedValueOnce("user-789");
    const first = await consumeSignInNonce("nonce-x");
    expect(first).toBe("user-789");

    // Second call: GETDEL already removed the key, Redis returns null
    mockRedis.getdel.mockResolvedValueOnce(null);
    const second = await consumeSignInNonce("nonce-x");
    expect(second).toBeNull();
  });
});

/**
 * Адрес возврата для входа по ссылке из письма (PR #916).
 *
 * Хранится в Redis ПРИ ТОКЕНЕ, а не параметром в самой ссылке: письмо
 * пересылают и цитируют, и цель редиректа, путешествующая через почтовый
 * ящик, — лишняя поверхность для подмены.
 */
describe("адрес возврата магической ссылки", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redisState.available = true;
    mockVerificationToken.deleteMany.mockResolvedValue({ count: 0 });
    mockVerificationToken.create.mockResolvedValue({});
  });

  it("сохраняет адрес под ключом токена с тем же TTL", async () => {
    const { generateAndStoreMagicLink } = await import(
      "@/modules/auth/email-magic-link.service"
    );

    await generateAndStoreMagicLink("u@e.com", undefined, "/for-team");

    const call = mockRedis.set.mock.calls.find(
      (args) => typeof args[0] === "string" && args[0].startsWith("magic-link:cb:"),
    );
    expect(call).toBeDefined();
    expect(call?.[1]).toBe("/for-team");
    expect(call?.[2]).toBe("EX");
    expect(call?.[3]).toBe(15 * 60);
  });

  it("без адреса ничего лишнего в Redis не пишет", async () => {
    const { generateAndStoreMagicLink } = await import(
      "@/modules/auth/email-magic-link.service"
    );

    await generateAndStoreMagicLink("u@e.com");

    const cbWrites = mockRedis.set.mock.calls.filter(
      (args) => typeof args[0] === "string" && args[0].startsWith("magic-link:cb:"),
    );
    expect(cbWrites).toHaveLength(0);
  });

  it("сам адрес в ссылку письма не попадает", async () => {
    const { generateAndStoreMagicLink, sendMagicLinkEmail } = await import(
      "@/modules/auth/email-magic-link.service"
    );
    const { sendTransactionalEmail } = await import(
      "@/modules/notifications/channels/email"
    );

    const token = await generateAndStoreMagicLink("u@e.com", undefined, "/for-team");
    await sendMagicLinkEmail("u@e.com", token);

    const sent = vi.mocked(sendTransactionalEmail).mock.calls.at(-1)?.[0];
    expect(sent).toBeTruthy();
    expect(JSON.stringify(sent)).not.toContain("for-team");
    expect(JSON.stringify(sent)).not.toContain("callbackUrl");
  });

  it("читает адрес один раз и удаляет ключ", async () => {
    const { consumeMagicLinkCallbackUrl } = await import(
      "@/modules/auth/email-magic-link.service"
    );
    mockRedis.get.mockResolvedValue("/for-team");

    const value = await consumeMagicLinkCallbackUrl("tok1");

    expect(value).toBe("/for-team");
    expect(mockRedis.del).toHaveBeenCalledWith("magic-link:cb:tok1");
  });

  it("нет сохранённого адреса — null, ключ не удаляется", async () => {
    const { consumeMagicLinkCallbackUrl } = await import(
      "@/modules/auth/email-magic-link.service"
    );
    mockRedis.get.mockResolvedValue(null);

    expect(await consumeMagicLinkCallbackUrl("tok2")).toBeNull();
    expect(mockRedis.del).not.toHaveBeenCalled();
  });

  it("Redis недоступен — вход не ломается, просто нет адреса", async () => {
    const { consumeMagicLinkCallbackUrl } = await import(
      "@/modules/auth/email-magic-link.service"
    );
    redisState.available = false;

    expect(await consumeMagicLinkCallbackUrl("tok3")).toBeNull();
    expect(mockRedis.get).not.toHaveBeenCalled();
  });
});
