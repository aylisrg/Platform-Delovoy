import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => null) }));
vi.mock("@/lib/permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/permissions")>()),
  getUserAdminAccess: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ prisma: {} }));
vi.mock("@/modules/clients/service", async () => {
  class ClientError extends Error {
    constructor(public code: string, message: string) {
      super(message);
    }
  }
  return { ClientError, createClient: vi.fn(), listClients: vi.fn() };
});

import { auth } from "@/lib/auth";
import { getUserAdminAccess } from "@/lib/permissions";
import { ClientError, createClient } from "@/modules/clients/service";
import { POST } from "../route";

const post = () =>
  POST(
    new NextRequest("http://localhost/api/clients", {
      method: "POST",
      body: JSON.stringify({ phone: "+79991234567" }),
    })
  );

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(auth).mockResolvedValue({ user: { id: "m1", role: "MANAGER" } } as never);
});

describe("POST /api/clients", () => {
  it("менеджер без раздела «Гости» карточку не создаёт", async () => {
    vi.mocked(getUserAdminAccess).mockResolvedValue({ role: "MANAGER", sections: ["cafe"] } as never);
    expect((await post()).status).toBe(403);
    expect(createClient).not.toHaveBeenCalled();
  });

  it("с разделом создаёт, занятый email — 409 с понятным текстом", async () => {
    vi.mocked(getUserAdminAccess).mockResolvedValue({ role: "MANAGER", sections: ["clients"] } as never);
    vi.mocked(createClient).mockResolvedValueOnce({ id: "c1" });
    expect((await post()).status).toBe(201);

    vi.mocked(createClient).mockRejectedValueOnce(
      new ClientError("CLIENT_EMAIL_DUPLICATE", "Гость с таким e-mail уже существует")
    );
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("Гость с таким e-mail уже существует");
  });
});
