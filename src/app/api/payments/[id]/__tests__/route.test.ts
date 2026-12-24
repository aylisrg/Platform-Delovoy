import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn() }));
vi.mock("@/modules/payments/service", () => ({ pollPayment: vi.fn() }));

import { rateLimit } from "@/lib/rate-limit";
import { pollPayment } from "@/modules/payments/service";
import { GET } from "../route";

const get = () =>
  GET(new NextRequest("http://localhost/api/payments/pay1"), {
    params: Promise.resolve({ id: "pay1" }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(rateLimit).mockResolvedValue(null);
});

it("отдаёт публичный статус платежа", async () => {
  vi.mocked(pollPayment).mockResolvedValue({ id: "pay1", status: "PENDING" } as never);
  const response = await get();
  expect(response.status).toBe(200);
  expect(rateLimit).toHaveBeenCalledWith(expect.any(NextRequest), "public");
});

it("неизвестный платёж — 404", async () => {
  vi.mocked(pollPayment).mockResolvedValue(null as never);
  expect((await get()).status).toBe(404);
});

it("сверх лимита в ЮKassa не ходим", async () => {
  vi.mocked(rateLimit).mockResolvedValue(NextResponse.json({}, { status: 429 }) as never);
  expect((await get()).status).toBe(429);
  expect(pollPayment).not.toHaveBeenCalled();
});
