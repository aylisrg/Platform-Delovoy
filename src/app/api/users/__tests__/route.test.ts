import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockAuth, mockCreateUser, mockResetPassword } = vi.hoisted(() => ({
  mockAuth: vi.fn(),
  mockCreateUser: vi.fn(),
  mockResetPassword: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ auth: mockAuth }));
vi.mock("@/modules/users/service", () => ({
  createUser: mockCreateUser,
  listUsers: vi.fn(),
  resetUserPassword: mockResetPassword,
}));

import { DomainError } from "@/modules/users/errors";
import { POST } from "../route";
import { PATCH } from "../[id]/password/route";

const input = { email: "a@b.com", password: "password123", name: "А", role: "USER", phone: "+79001234567" };

function json(method: string, body: unknown) {
  return new Request("https://example.test/api/users", { method, body: JSON.stringify(body) });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.mockResolvedValue({ user: { id: "admin-1", role: "SUPERADMIN" } });
});

describe("POST /api/users", () => {
  it("создаёт пользователя от имени вошедшего суперадмина", async () => {
    mockCreateUser.mockResolvedValue({ id: "u1" });
    expect((await POST(json("POST", input))).status).toBe(201);
    expect(mockCreateUser).toHaveBeenCalledWith(input, "admin-1");
  });

  it("занятый телефон → 409 с понятным текстом, а не 500", async () => {
    mockCreateUser.mockRejectedValue(new DomainError("PHONE_IN_USE", "Этот телефон уже указан", 409));
    const res = await POST(json("POST", input));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("PHONE_IN_USE");
  });
});

describe("PATCH /api/users/[id]/password", () => {
  const params = { params: Promise.resolve({ id: "u1" }) };

  it("передаёт автора сброса для журнала", async () => {
    const res = await PATCH(json("PATCH", { password: "new-password" }), params);
    expect(res.status).toBe(200);
    expect(mockResetPassword).toHaveBeenCalledWith("u1", "new-password", "admin-1");
  });

  it("не суперадмин → 403", async () => {
    mockAuth.mockResolvedValue({ user: { id: "m1", role: "ADMIN" } });
    expect((await PATCH(json("PATCH", { password: "new-password" }), params)).status).toBe(403);
    expect(mockResetPassword).not.toHaveBeenCalled();
  });
});
