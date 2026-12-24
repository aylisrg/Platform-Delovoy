import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRefund, getPayment, listPaymentRefunds } from "../client";

const refund = {
  id: "yk-ref-1",
  status: "succeeded",
  amount: { value: "1500.00", currency: "RUB" },
  payment_id: "yk1",
  created_at: "2026-07-09T10:05:00.000Z",
};
const body = { payment_id: "yk1", amount: { value: "1500.00", currency: "RUB" as const } };

const fetchMock = vi.fn();
const keyOf = (call: number) => fetchMock.mock.calls[call][1].headers["Idempotence-Key"];

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("YOOKASSA_SHOP_ID", "shop");
  vi.stubEnv("YOOKASSA_SECRET_KEY", "test_key");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("каждый запрос ограничен по времени", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  fetchMock.mockRejectedValue(new DOMException("timed out", "TimeoutError"));

  const result = expect(getPayment("yk1")).rejects.toMatchObject({ code: "network_error", httpStatus: 0 });
  await vi.runAllTimersAsync();
  await result;

  expect(fetchMock).toHaveBeenCalledTimes(3);
  expect(timeout).toHaveBeenCalledWith(15_000);
  for (const [, init] of fetchMock.mock.calls) expect(init.signal).toBeInstanceOf(AbortSignal);
});

it("обрыв на чтении тела — повтор с тем же ключом, а не потерянный возврат", async () => {
  fetchMock
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => { throw new TypeError("terminated"); } })
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => refund });

  const result = createRefund(body, "key-1");
  await vi.runAllTimersAsync();

  await expect(result).resolves.toMatchObject({ id: "yk-ref-1" });
  expect(keyOf(0)).toBe("key-1");
  expect(keyOf(1)).toBe("key-1");
});

it("список возвратов: только по запрошенному платежу", async () => {
  fetchMock.mockResolvedValue({
    ok: true, status: 200,
    json: async () => ({ type: "list", items: [refund, { ...refund, id: "other", payment_id: "yk2" }] }),
  });

  await expect(listPaymentRefunds("yk1")).resolves.toEqual([expect.objectContaining({ id: "yk-ref-1" })]);
  expect(fetchMock.mock.calls[0][0]).toBe("https://api.yookassa.ru/v3/refunds?payment_id=yk1&limit=100");
});
