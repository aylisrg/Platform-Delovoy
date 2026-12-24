import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuth, mockRequestEmailAttach, mockTakeAttempt } = vi.hoisted(() => ({
  mockAuth: vi.fn(),
  mockRequestEmailAttach: vi.fn(),
  mockTakeAttempt: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: mockAuth }));
vi.mock("@/modules/profile/service", () => ({ requestEmailAttach: mockRequestEmailAttach }));
vi.mock("@/modules/analytics/dashboard-events", () => ({ recordDashboardEvent: vi.fn() }));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  takeAttempt: mockTakeAttempt,
}));

import { POST } from "../route";

function post(body: unknown) {
  return new Request("https://example.test/api/profile/contacts/email/request", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-real-ip": "5.5.5.5" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.mockResolvedValue({ user: { id: "u1" } });
  mockTakeAttempt.mockResolvedValue({ allowed: true });
  mockRequestEmailAttach.mockResolvedValue({ sent: true });
});

describe("POST /api/profile/contacts/email/request", () => {
  it("отправляет письмо и считает попытку по пользователю, IP и адресу получателя", async () => {
    const res = await POST(post({ email: "new@e.com" }));

    expect(res.status).toBe(200);
    expect(mockRequestEmailAttach).toHaveBeenCalledWith("u1", { email: "new@e.com" });
    const tiers = mockTakeAttempt.mock.calls[0][1] as Array<{ name: string; subject: string }>;
    expect(tiers.map((t) => [t.name, t.subject])).toEqual([
      ["user", "u1"],
      ["ip", "5.5.5.5"],
      ["email", "new@e.com"],
    ]);
  });

  it("лимит исчерпан → 429, письмо не уходит", async () => {
    mockTakeAttempt.mockResolvedValue({ allowed: false, retryAfterSeconds: 60 });
    const res = await POST(post({ email: "new@e.com" }));
    expect(res.status).toBe(429);
    expect(mockRequestEmailAttach).not.toHaveBeenCalled();
  });

  it("гость → 401, лимит не трогаем", async () => {
    mockAuth.mockResolvedValue(null);
    expect((await POST(post({ email: "new@e.com" }))).status).toBe(401);
    expect(mockTakeAttempt).not.toHaveBeenCalled();
  });
});
