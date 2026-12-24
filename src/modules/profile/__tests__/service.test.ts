import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  getProfile,
  updateName,
  detachChannel,
  requestEmailAttach,
  confirmEmailAttach,
  attachPhone,
} from "../service";

// ── Mocks ────────────────────────────────────────────────────────────────────

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(async (operations: Promise<unknown>[]) => Promise.all(operations)),
    user: {
      findUniqueOrThrow: vi.fn(),
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    account: {
      deleteMany: vi.fn(),
    },
    auditLog: {
      create: vi.fn(),
    },
  },
}));

vi.mock("@/lib/redis", () => {
  const store: Record<string, string> = {};
  return {
    redisAvailable: true,
    redis: {
      get: vi.fn(async (key: string) => store[key] ?? null),
      set: vi.fn(async (key: string, value: string) => {
        store[key] = value;
      }),
      del: vi.fn(async (key: string) => {
        delete store[key];
      }),
    },
  };
});

vi.mock("@/modules/notifications/channels/email", () => ({
  sendTransactionalEmail: vi.fn(async () => ({ success: true })),
}));

// ── Helpers ───────────────────────────────────────────────────────────────────

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { redis } from "@/lib/redis";

function mockUser(overrides: Record<string, unknown> = {}) {
  return {
    id: "user-1",
    name: "Иван",
    image: null,
    email: null,
    phone: null,
    telegramId: "tg-123",
    vkId: null,
    accounts: [],
    passwordHash: null,
    ...overrides,
  };
}

// ── getProfile ────────────────────────────────────────────────────────────────

describe("getProfile", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns profile with contacts and yandex account", async () => {
    vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(
      mockUser({
        email: "test@test.com",
        phone: "+79001234567",
        accounts: [{ providerAccountId: "yandex-123" }],
      }) as never,
    );

    const profile = await getProfile("user-1");

    expect(profile.id).toBe("user-1");
    expect(profile.name).toBe("Иван");
    expect(profile.contacts.telegram).toBe("tg-123");
    expect(profile.contacts.email).toBe("test@test.com");
    expect(profile.contacts.phone).toBe("+79001234567");
    expect(profile.contacts.yandex).toEqual({
      email: "test@test.com",
      name: "Иван",
    });
  });

  it("returns null yandex when no yandex account", async () => {
    vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(
      mockUser() as never,
    );

    const profile = await getProfile("user-1");

    expect(profile.contacts.email).toBeNull();
    expect(profile.contacts.phone).toBeNull();
    expect(profile.contacts.yandex).toBeNull();
  });
});

// ── updateName ────────────────────────────────────────────────────────────────

describe("updateName", () => {
  beforeEach(() => vi.clearAllMocks());

  it("updates and returns new name", async () => {
    vi.mocked(prisma.user.update).mockResolvedValue({ name: "Пётр" } as never);

    const result = await updateName("user-1", { name: "Пётр" });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { name: "Пётр" },
      select: { name: true },
    });
    expect(result.name).toBe("Пётр");
  });
});

// ── requestEmailAttach ────────────────────────────────────────────────────────

describe("requestEmailAttach", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sends verification email for new email", async () => {
    vi.mocked(prisma.user.findUnique)
      .mockResolvedValueOnce({ email: null } as never) // current user
      .mockResolvedValueOnce(null); // no other owner

    const result = await requestEmailAttach("user-1", {
      email: "new@test.com",
    });

    expect(result.sent).toBe(true);
    expect(redis.set).toHaveBeenCalled();
  });

  it("throws EMAIL_ALREADY_ATTACHED if same email", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      email: "same@test.com",
    } as never);

    await expect(
      requestEmailAttach("user-1", { email: "same@test.com" }),
    ).rejects.toMatchObject({ code: "EMAIL_ALREADY_ATTACHED" });
  });

  it("throws EMAIL_IN_USE if owned by another user", async () => {
    vi.mocked(prisma.user.findUnique)
      .mockResolvedValueOnce({ email: null } as never)
      .mockResolvedValueOnce({ id: "other-user" } as never);

    await expect(
      requestEmailAttach("user-1", { email: "taken@test.com" }),
    ).rejects.toMatchObject({ code: "EMAIL_IN_USE" });
  });
});

// ── confirmEmailAttach ────────────────────────────────────────────────────────

describe("confirmEmailAttach", () => {
  beforeEach(() => vi.clearAllMocks());

  it("attaches email on valid token", async () => {
    const token = "abc123token";
    // Simulate stored value in Redis
    vi.mocked(redis.get).mockResolvedValue(`${token}:test@test.com` as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null); // not taken
    vi.mocked(prisma.user.update).mockResolvedValue({} as never);

    const result = await confirmEmailAttach("user-1", { token });

    expect(result.email).toBe("test@test.com");
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: {
        email: "test@test.com",
        emailNormalized: "test@test.com",
        emailVerified: expect.any(Date),
      },
    });
  });

  it("снимает ключ адреса с аккаунта, от которого адрес раньше отвязали", async () => {
    vi.mocked(redis.get).mockResolvedValue("tok:test@test.com" as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);

    await confirmEmailAttach("user-1", { token: "tok" });

    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        id: { not: "user-1" },
        emailNormalized: "test@test.com",
        // Аккаунт, где это действующий адрес, не трогаем.
        OR: [
          { email: null },
          { NOT: { email: { equals: "test@test.com", mode: "insensitive" } } },
        ],
      }),
      data: { emailNormalized: null },
    });
  });

  it("адрес заняли между проверкой и записью — понятная ошибка, а не 500", async () => {
    vi.mocked(redis.get).mockResolvedValue("tok:test@test.com" as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue(null);
    vi.mocked(prisma.$transaction).mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("unique", { code: "P2002", clientVersion: "6" }),
    );

    await expect(confirmEmailAttach("user-1", { token: "tok" })).rejects.toMatchObject({
      code: "EMAIL_IN_USE",
    });
  });

  it("throws INVALID_TOKEN when redis has no entry", async () => {
    vi.mocked(redis.get).mockResolvedValue(null);

    await expect(
      confirmEmailAttach("user-1", { token: "wrong" }),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });

  it("throws INVALID_TOKEN on token mismatch", async () => {
    vi.mocked(redis.get).mockResolvedValue(
      "correcttoken:test@test.com" as never,
    );

    await expect(
      confirmEmailAttach("user-1", { token: "wrongtoken" }),
    ).rejects.toMatchObject({ code: "INVALID_TOKEN" });
  });
});

// ── requestEmailAttach – SEND_FAILED ─────────────────────────────────────────

describe("requestEmailAttach – SEND_FAILED", () => {
  beforeEach(() => vi.clearAllMocks());

  it("throws SEND_FAILED when email send fails", async () => {
    const { sendTransactionalEmail } = await import(
      "@/modules/notifications/channels/email"
    );
    vi.mocked(sendTransactionalEmail).mockResolvedValueOnce({
      success: false,
    } as never);

    vi.mocked(prisma.user.findUnique)
      .mockResolvedValueOnce({ email: null } as never)
      .mockResolvedValueOnce(null);

    await expect(
      requestEmailAttach("user-1", { email: "new@test.com" }),
    ).rejects.toMatchObject({ code: "SEND_FAILED" });
  });
});

// ── confirmEmailAttach – race condition ───────────────────────────────────────

describe("confirmEmailAttach – race condition", () => {
  beforeEach(() => vi.clearAllMocks());

  it("throws EMAIL_IN_USE if email taken by another user between request and confirm", async () => {
    const token = "racetoken";
    vi.mocked(redis.get).mockResolvedValue(`${token}:race@test.com` as never);
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      id: "other-user",
    } as never);

    await expect(confirmEmailAttach("user-1", { token })).rejects.toMatchObject(
      { code: "EMAIL_IN_USE" },
    );
  });
});

// ── attachPhone ───────────────────────────────────────────────────────────────

describe("attachPhone", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.user.findFirst).mockResolvedValue(null);
  });

  it("directly attaches a new phone number", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({ phone: null } as never);
    vi.mocked(prisma.user.update).mockResolvedValue({} as never);

    const result = await attachPhone("user-1", { phone: "79001234567" });

    expect(result.phone).toBe("+79001234567");
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { phone: "+79001234567", phoneNormalized: null },
    });
  });

  it("normalizes 8-prefixed Russian numbers", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({ phone: null } as never);
    vi.mocked(prisma.user.update).mockResolvedValue({} as never);

    const result = await attachPhone("user-1", { phone: "89001234567" });

    expect(result.phone).toBe("+79001234567");
  });

  it("throws PHONE_ALREADY_ATTACHED if same phone", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      phone: "+79001234567",
    } as never);

    await expect(
      attachPhone("user-1", { phone: "79001234567" }),
    ).rejects.toMatchObject({ code: "PHONE_ALREADY_ATTACHED" });
  });

  it("throws PHONE_IN_USE if owned by another user", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({ phone: null } as never);
    vi.mocked(prisma.user.findFirst).mockResolvedValueOnce({ id: "other" } as never);

    await expect(
      attachPhone("user-1", { phone: "79001234567" }),
    ).rejects.toMatchObject({ code: "PHONE_IN_USE" });
  });

  it("номер в свободном виде занят, только если в аккаунт можно войти: карточка гостя не мешает", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({ phone: null } as never);
    vi.mocked(prisma.user.update).mockResolvedValue({} as never);

    await attachPhone("user-1", { phone: "89001234567" });

    expect(vi.mocked(prisma.user.findFirst).mock.calls[0][0]?.where).toEqual({
      id: { not: "user-1" },
      mergedIntoUserId: null,
      OR: [
        { phone: "+79001234567" },
        {
          phoneNormalized: "+79001234567",
          OR: ["email", "telegramId", "vkId", "passwordHash"].map((field) => ({ [field]: { not: null } })),
        },
      ],
    });
  });

  it("гонка за номер → PHONE_IN_USE (409), а не 500", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({ phone: null } as never);
    vi.mocked(prisma.user.update).mockRejectedValueOnce(
      Object.assign(new Error("Unique constraint failed"), { code: "P2002" }),
    );
    await expect(
      attachPhone("user-1", { phone: "79001234567" }),
    ).rejects.toMatchObject({ code: "PHONE_IN_USE" });
  });

  // phoneNormalized — ключ входа через Telegram. Человек, вписавший чужой
  // номер, не должен стать «хозяином» этого номера для бота.
  it("непроверенный номер не становится ключом входа, прежний ключ снимается", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      phone: "+79007654321",
      phoneNormalized: "+79007654321",
    } as never);
    vi.mocked(prisma.user.update).mockResolvedValue({} as never);

    await attachPhone("user-1", { phone: "79001234567" });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { phone: "+79001234567", phoneNormalized: null },
    });
  });

  it("номер, уже подтверждённый у этого аккаунта, подтверждение не теряет", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValueOnce({
      phone: "8 (900) 123-45-67",
      phoneNormalized: "+79001234567",
    } as never);
    vi.mocked(prisma.user.update).mockResolvedValue({} as never);

    await attachPhone("user-1", { phone: "79001234567" });

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { phone: "+79001234567" },
    });
  });

  it("throws VALIDATION_ERROR for invalid phone", async () => {
    await expect(attachPhone("user-1", { phone: "123" })).rejects.toMatchObject(
      { code: "VALIDATION_ERROR" },
    );
  });
});

// ── detachChannel ────────────────────────────────────────────────────────────

describe("detachChannel", () => {
  beforeEach(() => vi.clearAllMocks());

  it("detaches telegram when user has multiple auth methods", async () => {
    vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(
      mockUser({
        telegramId: "tg-123",
        email: "a@b.com",
        accounts: [],
      }) as never,
    );
    vi.mocked(prisma.user.update).mockResolvedValue({} as never);
    vi.mocked(prisma.auditLog.create).mockResolvedValue({} as never);

    const result = await detachChannel("user-1", "telegram");

    expect(result.detached).toBe("telegram");
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { telegramId: null },
    });
  });

  it("отвязка телефона снимает и ключ входа через Telegram", async () => {
    vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(
      mockUser({ email: "a@b.com", phone: "+79001234567", accounts: [] }) as never,
    );
    vi.mocked(prisma.user.update).mockResolvedValue({} as never);

    await detachChannel("user-1", "phone");

    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { phone: null, phoneNormalized: null },
    });
  });

  it("detaches yandex account", async () => {
    vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(
      mockUser({
        telegramId: "tg-123",
        accounts: [{ provider: "yandex" }],
      }) as never,
    );
    vi.mocked(prisma.account.deleteMany).mockResolvedValue({
      count: 1,
    } as never);
    vi.mocked(prisma.auditLog.create).mockResolvedValue({} as never);

    const result = await detachChannel("user-1", "yandex");

    expect(result.detached).toBe("yandex");
    expect(prisma.account.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", provider: "yandex" },
    });
  });

  it("throws LAST_AUTH_METHOD when only one auth method left", async () => {
    vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(
      mockUser({
        telegramId: "tg-123",
        email: null,
        phone: null,
        accounts: [],
      }) as never,
    );

    await expect(detachChannel("user-1", "telegram")).rejects.toMatchObject({
      code: "LAST_AUTH_METHOD",
    });
  });

  it("throws NOT_ATTACHED when channel not connected", async () => {
    vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(
      mockUser({
        telegramId: "tg-123",
        email: "a@b.com",
        phone: null,
        accounts: [],
      }) as never,
    );

    await expect(detachChannel("user-1", "phone")).rejects.toMatchObject({
      code: "NOT_ATTACHED",
    });
  });

  it("creates audit log on successful detach", async () => {
    vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(
      mockUser({
        telegramId: "tg-123",
        email: "a@b.com",
        accounts: [],
      }) as never,
    );
    vi.mocked(prisma.user.update).mockResolvedValue({} as never);
    vi.mocked(prisma.auditLog.create).mockResolvedValue({} as never);

    await detachChannel("user-1", "email");

    // По emailNormalized бот привязывает Telegram: ключ не должен пережить адрес.
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "user-1" },
      data: { email: null, emailNormalized: null, emailVerified: null },
    });
    expect(prisma.auditLog.create).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        action: "profile.detach",
        entity: "User",
        entityId: "user-1",
        metadata: { channel: "email" },
      },
    });
  });
});

it("cannot detach email when only a password, phone and retired OAuth would remain", async () => {
  vi.mocked(prisma.user.findUniqueOrThrow).mockResolvedValue(
    mockUser({
      email: "a@b.com",
      telegramId: null,
      phone: "+79001234567",
      passwordHash: "hash",
      accounts: [{ provider: "yandex" }],
    }) as never,
  );
  await expect(detachChannel("user-1", "email")).rejects.toMatchObject({
    code: "LAST_AUTH_METHOD",
  });
});
