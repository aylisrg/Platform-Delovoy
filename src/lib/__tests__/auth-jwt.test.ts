import { describe, it, expect, vi, beforeEach } from "vitest";

// Capture the config NextAuth is called with to exercise the real callbacks.
type JwtArgs = { token: Record<string, unknown>; user?: Record<string, unknown>; trigger?: string };
type Captured = {
  callbacks: { jwt: (args: JwtArgs) => Promise<Record<string, unknown> | null> };
  events: { signIn: (msg: Record<string, unknown>) => Promise<void> };
};
const captured = vi.hoisted(() => ({ config: null as unknown }));

vi.mock("next-auth", () => ({
  default: (config: unknown) => {
    captured.config = config;
    return { handlers: {}, signIn: vi.fn(), signOut: vi.fn(), auth: vi.fn() };
  },
}));
vi.mock("next-auth/providers/credentials", () => ({ default: (c: unknown) => c }));
vi.mock("@auth/prisma-adapter", () => ({ PrismaAdapter: () => ({}) }));
vi.mock("@/modules/auth/magic-link-authorize", () => ({ authorizeMagicLinkNonce: vi.fn() }));
vi.mock("@/modules/auth/password-authorize", () => ({ authorizePassword: vi.fn() }));
vi.mock("@/modules/auth/telegram-token-jwt", () => ({ verifyTelegramTokenJwt: vi.fn() }));
vi.mock("@/modules/auth/telegram-deep-link", () => ({ reserveJti: vi.fn() }));
vi.mock("@/lib/audit", () => ({ logAuthEvent: vi.fn() }));
vi.mock("@/lib/auth-providers/vk-id", () => ({ VkIdProvider: () => ({}) }));
vi.mock("@/modules/auth/vk-id-authorize", () => ({ handleVkIdSignIn: vi.fn() }));

vi.mock("@/lib/db", () => ({
  prisma: { user: { findUnique: vi.fn(), update: vi.fn() } },
}));
const mockSections = vi.fn();
vi.mock("@/lib/permissions", () => ({
  getUserAdminSections: (...a: unknown[]) => mockSections(...a),
  ADMIN_SECTION_SLUGS: [],
}));
const mockState = vi.fn();
vi.mock("@/lib/session-revocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-revocation")>()),
  getAuthState: (...a: unknown[]) => mockState(...a),
}));

import { prisma } from "@/lib/db";
import { passwordTag } from "@/lib/session-revocation";
import { handleVkIdSignIn } from "@/modules/auth/vk-id-authorize";
import "@/lib/auth";

function cfg(): Captured {
  return captured.config as Captured;
}

const baseToken = { id: "u1", role: "MANAGER", adminSections: ["cafe"], sv: 2 };

beforeEach(() => {
  vi.clearAllMocks();
  mockSections.mockResolvedValue(["cafe"]);
});

describe("jwt callback — session revocation (ADR 2026-10-25 §Q1)", () => {
  it("login stamps sv, role and sections from the DB", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ role: "ADMIN", sessionVersion: 5 } as never);
    mockSections.mockResolvedValue(["gazebos", "ps-park", "inventory"]);
    const res = await cfg().callbacks.jwt({ token: { id: "u1" }, user: { id: "u1", role: "ADMIN" } });
    expect(res).toMatchObject({ role: "ADMIN", sv: 5, adminSections: ["gazebos", "ps-park", "inventory"] });
    expect(mockState).not.toHaveBeenCalled();
  });

  it("matching version leaves the token untouched", async () => {
    mockState.mockResolvedValue({ sessionVersion: 2, role: "MANAGER", merged: false });
    const res = await cfg().callbacks.jwt({ token: { ...baseToken } });
    expect(res).toEqual(baseToken);
    expect(mockSections).not.toHaveBeenCalled();
  });

  it("token issued before the column (no sv) is valid while the version is 0", async () => {
    mockState.mockResolvedValue({ sessionVersion: 0, role: "MANAGER", merged: false });
    const { sv: _sv, ...legacy } = baseToken;
    const res = await cfg().callbacks.jwt({ token: { ...legacy } });
    expect(res).toEqual(legacy);
  });

  it("bumped version re-reads role and sections: excluded user loses staff access", async () => {
    mockState.mockResolvedValue({ sessionVersion: 3, role: "USER", merged: false });
    mockSections.mockResolvedValue([]);
    const res = await cfg().callbacks.jwt({ token: { ...baseToken } });
    expect(res).toMatchObject({ role: "USER", adminSections: [], sv: 3 });
  });

  it("merged or deleted account → null (Auth.js clears the session cookie)", async () => {
    mockState.mockResolvedValue({ sessionVersion: 2, role: "USER", merged: true });
    expect(await cfg().callbacks.jwt({ token: { ...baseToken } })).toBeNull();
    mockState.mockResolvedValue(null);
    expect(await cfg().callbacks.jwt({ token: { ...baseToken } })).toBeNull();
  });

  it("infrastructure outage fails open", async () => {
    mockState.mockResolvedValue("unavailable");
    expect(await cfg().callbacks.jwt({ token: { ...baseToken } })).toEqual(baseToken);
  });

  it("section reload failure after a bump drops staff claims instead of keeping stale ones", async () => {
    mockState.mockResolvedValue({ sessionVersion: 9, role: "MANAGER", merged: false });
    mockSections.mockRejectedValue(new Error("db down"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await cfg().callbacks.jwt({ token: { ...baseToken } });
    expect(res).toMatchObject({ role: "USER", adminSections: [] });
  });
});

describe("jwt callback — сброс пароля закрывает сессии", () => {
  const oldTag = passwordTag("old-hash");
  const newTag = passwordTag("new-hash");

  it("вход записывает отпечаток пароля в токен", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "MANAGER",
      sessionVersion: 2,
      passwordHash: "old-hash",
    } as never);
    const res = await cfg().callbacks.jwt({ token: { id: "u1" }, user: { id: "u1", role: "MANAGER" } });
    expect(res).toMatchObject({ sv: 2, pwd: oldTag });
  });

  it("токен, выпущенный до сброса, становится недействителен", async () => {
    mockState.mockResolvedValue({ sessionVersion: 3, role: "MANAGER", merged: false, passwordTag: newTag });
    expect(await cfg().callbacks.jwt({ token: { ...baseToken, pwd: oldTag } })).toBeNull();
  });

  it("его нельзя спасти запросом session.update()", async () => {
    vi.mocked(prisma.user.findUnique).mockResolvedValue({
      role: "MANAGER",
      sessionVersion: 3,
      passwordHash: "new-hash",
    } as never);
    const res = await cfg().callbacks.jwt({ token: { ...baseToken, pwd: oldTag }, trigger: "update" });
    expect(res).toBeNull();
  });

  it("смена прав без смены пароля сессию не закрывает", async () => {
    mockState.mockResolvedValue({ sessionVersion: 3, role: "ADMIN", merged: false, passwordTag: oldTag });
    const res = await cfg().callbacks.jwt({ token: { ...baseToken, pwd: oldTag } });
    expect(res).toMatchObject({ role: "ADMIN", sv: 3 });
  });

  it("токен без отпечатка получает его при первом же запросе", async () => {
    mockState.mockResolvedValue({ sessionVersion: 2, role: "MANAGER", merged: false, passwordTag: oldTag });
    const res = await cfg().callbacks.jwt({ token: { ...baseToken } });
    expect(res).toMatchObject({ pwd: oldTag });
  });
});

describe("events.signIn — VK ID", () => {
  // callback signIn вызывается до создания пользователя: при первом входе
  // vkId, телефон и слияние аккаунтов молча терялись.
  it("дозаполняет аккаунт, когда пользователь уже создан", async () => {
    const profile = { user: { user_id: "42" } };
    await cfg().events.signIn({
      user: { id: "u-new" },
      account: { provider: "vk-id" },
      profile,
      isNewUser: true,
    });
    expect(handleVkIdSignIn).toHaveBeenCalledWith("u-new", profile);
  });

  it("сбой дозаполнения вход не ломает, остальных провайдеров это не касается", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(handleVkIdSignIn).mockRejectedValueOnce(new Error("db"));
    await cfg().events.signIn({ user: { id: "u1" }, account: { provider: "vk-id" }, profile: {} });
    expect(prisma.user.update).toHaveBeenCalled();

    vi.mocked(handleVkIdSignIn).mockClear();
    await cfg().events.signIn({ user: { id: "u1" }, account: { provider: "credentials" } });
    expect(handleVkIdSignIn).not.toHaveBeenCalled();
  });
});

describe("events.signIn — lastLoginAt (ADR 2026-10-25 §Q11)", () => {
  it("records the login time for every provider, including telegram-token", async () => {
    await cfg().events.signIn({ user: { id: "u1" }, account: { provider: "telegram-token" } });
    expect(prisma.user.update).toHaveBeenCalledWith({
      where: { id: "u1" },
      data: { lastLoginAt: expect.any(Date) },
    });
  });
});
