import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const { state, bus } = vi.hoisted(() => ({
  state: { access: { role: "MANAGER" as string | null, sections: ["gazebos"] } },
  bus: { listener: null as ((event: object) => void) | null },
}));

vi.mock("@/lib/auth", () => ({ auth: async () => ({ user: { id: "m", role: "MANAGER" } }) }));
vi.mock("@/lib/permissions", () => ({ getUserAdminAccess: async () => state.access }));
vi.mock("@/lib/realtime/presence", () => ({ markAdminOnline: vi.fn(), markAdminOffline: vi.fn() }));
vi.mock("@/lib/admin-events", () => ({
  subscribeAdminEvents: (listener: (event: object) => void) => {
    bus.listener = listener;
    return () => {
      bus.listener = null;
    };
  },
}));

import { GET } from "../route";

let ac: AbortController;
let received: string;

beforeEach(async () => {
  vi.useFakeTimers();
  state.access = { role: "MANAGER", sections: ["gazebos"] };
  received = "";
  ac = new AbortController();
  const res = await GET(new NextRequest("http://localhost/api/admin/events/stream", { signal: ac.signal }));
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      received += decoder.decode(value);
    }
  })();
  await vi.advanceTimersByTimeAsync(0);
});

afterEach(async () => {
  ac.abort();
  await vi.advanceTimersByTimeAsync(0);
  vi.useRealTimers();
});

const emit = async (id: string, moduleSlug: string) => {
  bus.listener?.({ id, moduleSlug });
  await vi.advanceTimersByTimeAsync(0);
};

describe("GET /api/admin/events/stream", () => {
  it("снятый раздел перестаёт приходить в уже открытую вкладку", async () => {
    await emit("before", "gazebos");
    expect(received).toContain("before");

    state.access = { role: "MANAGER", sections: ["cafe"] };
    await vi.advanceTimersByTimeAsync(30_000);
    await emit("after", "gazebos");
    await emit("granted", "cafe");
    expect(received).not.toContain("after");
    expect(received).toContain("granted");
  });

  it("исключённому из команды поток закрывается", async () => {
    state.access = { role: "USER", sections: [] };
    await vi.advanceTimersByTimeAsync(30_000);
    expect(bus.listener).toBeNull();
  });
});
