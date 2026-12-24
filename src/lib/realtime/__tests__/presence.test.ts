import { describe, it, expect, vi, beforeEach } from "vitest";

/** Крошечный Redis с TTL: нас интересует именно срок жизни ключей. */
const { fake } = vi.hoisted(() => {
  const store = new Map<string, { value: Set<string> | string; expiresAt: number }>();
  const live = (key: string) => {
    const entry = store.get(key);
    if (entry && entry.expiresAt <= Date.now()) store.delete(key);
    return store.get(key);
  };
  const fake = {
    store,
    sadd: async (key: string, member: string) => {
      const entry = live(key) ?? { value: new Set<string>(), expiresAt: Infinity };
      (entry.value as Set<string>).add(member);
      store.set(key, entry);
    },
    srem: async (key: string, member: string) => {
      const entry = live(key);
      if (!entry) return;
      (entry.value as Set<string>).delete(member);
      if ((entry.value as Set<string>).size === 0) store.delete(key);
    },
    scard: async (key: string) => (live(key)?.value as Set<string> | undefined)?.size ?? 0,
    set: async (key: string, value: string, _ex: string, ttl: number) => {
      store.set(key, { value, expiresAt: Date.now() + ttl * 1000 });
    },
    expire: async (key: string, ttl: number) => {
      const entry = live(key);
      if (entry) entry.expiresAt = Date.now() + ttl * 1000;
    },
    del: async (key: string) => void store.delete(key),
    exists: async (key: string) => (live(key) ? 1 : 0),
  };
  return { fake };
});

vi.mock("@/lib/redis", () => ({ redis: fake, redisAvailable: true }));

import { isAnyAdminOnline, isOnline, markAdminOffline, markAdminOnline, markOffline, markOnline } from "../presence";

beforeEach(() => {
  vi.useFakeTimers();
  fake.store.clear();
});

describe("presence", () => {
  it("после падения процесса ключей не остаётся: у каждого есть срок жизни", async () => {
    await markOnline("u", "c1");
    await markAdminOnline("a", "c2");
    for (const [key, entry] of fake.store) expect(entry.expiresAt, key).toBeLessThan(Infinity);

    vi.advanceTimersByTime(61_000);
    expect(await isOnline("u")).toBe(false);
    expect(await isAnyAdminOnline()).toBe(false);
  });

  it("keepalive возвращает статус, даже если ключ успел истечь", async () => {
    await markOnline("u", "c1");
    vi.advanceTimersByTime(61_000);
    await markOnline("u", "c1");
    expect(await isOnline("u")).toBe(true);
  });

  it("закрытие одной вкладки не выводит из сети вторую — у клиента и у сотрудника", async () => {
    await markOnline("u", "tab1");
    await markOnline("u", "tab2");
    await markOffline("u", "tab1");
    expect(await isOnline("u")).toBe(true);

    await markAdminOnline("a", "tab1");
    await markAdminOnline("a", "tab2");
    await markAdminOffline("a", "tab1");
    expect(await isAnyAdminOnline()).toBe(true);
    await markAdminOffline("a", "tab2");
    expect(await isAnyAdminOnline()).toBe(false);
  });
});
