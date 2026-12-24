import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextRequest } from "next/server";

const { createGazebo, createPs, verifyWebAppToken } = vi.hoisted(() => ({
  createGazebo: vi.fn(),
  createPs: vi.fn(),
  verifyWebAppToken: vi.fn(),
}));

vi.mock("@/lib/webapp-auth", () => ({ verifyWebAppToken }));
vi.mock("@/lib/logger", () => ({ logAudit: vi.fn() }));
vi.mock("@/modules/gazebos/service", () => ({ createBooking: createGazebo, BookingError: class extends Error {} }));
vi.mock("@/modules/ps-park/service", () => ({ createBooking: createPs, PSBookingError: class extends Error {} }));

import { POST } from "../route";

const slot = { resourceId: "g1", date: "2027-05-01", startTime: "12:00", endTime: "16:00" };
const post = (body: string) =>
  POST(new Request("http://localhost/api/webapp/book", { method: "POST", body }) as NextRequest);

beforeEach(() => {
  vi.clearAllMocks();
  verifyWebAppToken.mockResolvedValue({ id: "u1", telegramId: "42" });
  createGazebo.mockResolvedValue({ id: "b1", manageToken: "secret-token" });
});

describe("POST /api/webapp/book", () => {
  it("создаёт бронь и отдаёт ссылку на неё, но не сам токен", async () => {
    const res = await post(JSON.stringify({ moduleSlug: "gazebos", ...slot }));
    expect(res.status).toBe(201);
    expect(createGazebo).toHaveBeenCalledWith("u1", slot);
    const { data } = await res.json();
    expect(data.manageUrl).toMatch(/\/booking\/secret-token$/);
    expect(data).not.toHaveProperty("manageToken");
  });

  it.each([
    ["несуществующая дата", JSON.stringify({ moduleSlug: "gazebos", ...slot, date: "2027-02-31" })],
    ["мусор в дате", JSON.stringify({ moduleSlug: "gazebos", ...slot, date: "завтра" })],
    ["время вне суток", JSON.stringify({ moduleSlug: "gazebos", ...slot, startTime: "25:00" })],
    ["не JSON", "{"],
  ])("%s — 422, а не 500", async (_name, body) => {
    const res = await post(body);
    expect(res.status).toBe(422);
    expect(createGazebo).not.toHaveBeenCalled();
  });

  it("без токена Mini App бронь не создаётся", async () => {
    verifyWebAppToken.mockResolvedValue(null);
    expect((await post(JSON.stringify({ moduleSlug: "gazebos", ...slot }))).status).toBe(401);
    expect(createGazebo).not.toHaveBeenCalled();
  });
});
