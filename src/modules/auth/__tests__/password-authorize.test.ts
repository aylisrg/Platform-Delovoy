import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  available: true,
  values: new Map<string, number | string>(),
}));

vi.mock("@/lib/redis", () => ({
  get redisAvailable() {
    return store.available;
  },
  redis: {
    exists: vi.fn(async (key: string) => (store.values.has(key) ? 1 : 0)),
    set: vi.fn(async (key: string, value: string) => void store.values.set(key, value)),
    multi: vi.fn(() => {
      const ops: Array<() => unknown> = [];
      const bump = (key: string, by: number) => {
        const next = Number(store.values.get(key) ?? 0) + by;
        store.values.set(key, next);
        return next;
      };
      const chain = {
        set: (key: string, value: number) => {
          ops.push(() => (store.values.has(key) ? null : (store.values.set(key, value), "OK")));
          return chain;
        },
        incr: (key: string) => (ops.push(() => bump(key, 1)), chain),
        decr: (key: string) => (ops.push(() => bump(key, -1)), chain),
        ttl: () => (ops.push(() => 60), chain),
        exec: async () => ops.map((op) => [null, op()]),
      };
      return chain;
    }),
  },
}));
vi.mock("@/lib/db", () => ({ prisma: { user: { findUnique: vi.fn() } } }));
vi.mock("@/lib/logger", () => ({ log: { warn: vi.fn() } }));
vi.mock("@/lib/audit", () => ({ logAuthEvent: vi.fn() }));
vi.mock("bcryptjs", () => ({
  default: { compare: vi.fn(async (password: string, hash: string) => hash === `hash:${password}`) },
}));
vi.mock("next-auth", () => ({
  CredentialsSignin: class CredentialsSignin extends Error {
    code = "credentials";
  },
}));

import bcrypt from "bcryptjs";
import { prisma } from "@/lib/db";
import { authorizePassword } from "../password-authorize";

const boss = { id: "u-boss", email: "boss@e.com", passwordHash: "hash:right" };

function from(ip: string) {
  return { headers: new Headers({ "x-real-ip": ip }) };
}
const login = (ip: string, password: string, email = "boss@e.com") =>
  authorizePassword({ email, password }, from(ip));

beforeEach(() => {
  vi.clearAllMocks();
  store.available = true;
  store.values.clear();
  vi.mocked(prisma.user.findUnique).mockImplementation((async ({ where }: { where: { email: string } }) =>
    where.email === boss.email ? boss : null) as never);
});

describe("authorizePassword", () => {
  it("верный пароль пускает, неверный и неизвестный email — null", async () => {
    expect(await login("1.1.1.1", "right", "  BOSS@e.com ")).toEqual(boss);
    expect(await login("1.1.1.1", "wrong")).toBeNull();
    expect(await login("1.1.1.1", "right", "nobody@e.com")).toBeNull();
    expect(await authorizePassword({ email: "boss@e.com" }, from("1.1.1.1"))).toBeNull();
  });

  it("шестая неудача подряд с одного IP → rate_limited, пароль уже не сверяется", async () => {
    for (let i = 0; i < 5; i++) expect(await login("1.1.1.1", `wrong-${i}`)).toBeNull();
    vi.mocked(bcrypt.compare).mockClear();

    // Даже верный пароль: иначе по разнице ответов перебор продолжался бы.
    await expect(login("1.1.1.1", "right")).rejects.toMatchObject({ code: "rate_limited" });
    expect(bcrypt.compare).not.toHaveBeenCalled();
    // Другого человека за тем же IP это не касается.
    expect(await login("1.1.1.1", "x", "other@e.com")).toBeNull();
  });

  it("удачные входы лимит не расходуют (e2e и общий компьютер)", async () => {
    for (let i = 0; i < 40; i++) expect(await login("1.1.1.1", "right")).toEqual(boss);
  });

  it("перебор с многих IP упирается в лимит адреса", async () => {
    let limited = 0;
    for (let i = 0; i < 40; i++) {
      await login(`9.9.9.${i}`, "guess").catch(() => limited++);
    }
    expect(limited).toBe(10);
  });

  it("такой перебор не закрывает вход владельцу с его обычного места", async () => {
    await login("7.7.7.7", "right");
    for (let i = 0; i < 40; i++) await login(`9.9.9.${i}`, "guess").catch(() => {});

    expect(await login("7.7.7.7", "right")).toEqual(boss);
  });

  it("без Redis вход работает", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    store.available = false;
    for (let i = 0; i < 10; i++) await login("1.1.1.1", "wrong");
    expect(await login("1.1.1.1", "right")).toEqual(boss);
  });
});
