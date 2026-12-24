import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const { createGazebo, prismaMock, verifyBotRequest } = vi.hoisted(() => ({
  createGazebo: vi.fn(),
  prismaMock: { user: { findUnique: vi.fn(), create: vi.fn() } },
  verifyBotRequest: vi.fn(),
}));

vi.mock("@/lib/bot-auth", () => ({ verifyBotRequest }));
vi.mock("@/lib/db", () => ({ prisma: prismaMock }));
vi.mock("@/lib/logger", () => ({ logAudit: vi.fn() }));
vi.mock("@/modules/gazebos/service", () => ({ createBooking: createGazebo, BookingError: class extends Error {} }));
vi.mock("@/modules/ps-park/service", () => ({ createBooking: vi.fn(), PSBookingError: class extends Error {} }));

import { POST } from "../route";

const slot = { resourceId: "g1", date: "2027-05-01", startTime: "12:00", endTime: "16:00" };
const post = (body: object) =>
  POST(
    new Request("http://localhost/api/bot/book", { method: "POST", body: JSON.stringify(body) }) as NextRequest,
  );

beforeEach(() => {
  vi.clearAllMocks();
  verifyBotRequest.mockReturnValue(true);
  prismaMock.user.findUnique.mockResolvedValue({ id: "u1" });
  createGazebo.mockResolvedValue({ id: "b1", manageToken: "secret-token" });
});

describe("POST /api/bot/book", () => {
  it("создаёт бронь и отдаёт ссылку на неё, но не сам токен", async () => {
    const res = await post({ telegramId: 42, moduleSlug: "gazebos", ...slot });
    expect(res.status).toBe(201);
    expect(createGazebo).toHaveBeenCalledWith("u1", slot);
    const { data } = await res.json();
    expect(data.manageUrl).toMatch(/\/booking\/secret-token$/);
    expect(data).not.toHaveProperty("manageToken");
  });

  it("мусор в дате — 422, и пользователь ради него не заводится", async () => {
    const res = await post({ telegramId: 42, moduleSlug: "gazebos", ...slot, date: "2027-13-01" });
    expect(res.status).toBe(422);
    expect(prismaMock.user.findUnique).not.toHaveBeenCalled();
    expect(createGazebo).not.toHaveBeenCalled();
  });

  it("чужой запрос без токена бота — 401", async () => {
    verifyBotRequest.mockReturnValue(false);
    expect((await post({ telegramId: 42, moduleSlug: "gazebos", ...slot })).status).toBe(401);
  });
});
