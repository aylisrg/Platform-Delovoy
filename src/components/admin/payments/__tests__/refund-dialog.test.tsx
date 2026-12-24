// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { PaymentsTable, RefundDialog } from "../payments-table";
import type { ComponentProps } from "react";
vi.mock("@/components/admin/header", () => ({ AdminHeader: () => null }));
const payment: ComponentProps<typeof RefundDialog>["payment"] = {
  id: "payment-1",
  amount: "1000",
  refundedAmount: "200",
  description: "Бронь беседки",
  status: "PARTIALLY_REFUNDED",
  moduleSlug: "gazebos",
  refunds: [],
  provider: "YOOKASSA",
  providerPaymentId: null,
  subjectType: "BOOKING",
  subjectId: "booking-1",
  paymentMethodType: "bank_card",
  cancellationReason: null,
  confirmationUrl: null,
  isTest: true,
  paidAt: null,
  createdAt: "2026-11-29T12:00:00Z",
};
beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("shows remaining amount, validates reason and sends one full refund", async () => {
  let resolve!: (value: Response) => void;
  vi.mocked(fetch).mockReturnValue(
    new Promise((done) => {
      resolve = done;
    }) as Promise<Response>,
  );
  const success = vi.fn();
  render(
    <RefundDialog payment={payment} onClose={vi.fn()} onSuccess={success} />,
  );
  const submit = screen.getByRole("button", { name: /Вернуть 800,00 ₽/ });
  fireEvent.click(submit);
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toContain("от 3 до 300");
  fireEvent.change(screen.getByLabelText("Причина возврата"), {
    target: { value: "Повторная оплата" },
  });
  fireEvent.click(submit);
  fireEvent.click(submit);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual({
    reason: "Повторная оплата",
  });
  expect(
    (screen.getByRole("button", { name: "Закрыть" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  resolve({ ok: true, json: async () => ({ success: true }) } as Response);
  await waitFor(() => expect(success).toHaveBeenCalledOnce());
});
it("keeps the reason after a failed request and allows retry", async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
  render(
    <RefundDialog payment={payment} onClose={vi.fn()} onSuccess={vi.fn()} />,
  );
  fireEvent.change(screen.getByLabelText("Причина возврата"), {
    target: { value: "Отмена по обращению" },
  });
  fireEvent.click(screen.getByRole("button", { name: /Вернуть 800/ }));
  await screen.findByText(/Нет связи с сервером/);
  expect(
    (screen.getByLabelText("Причина возврата") as HTMLTextAreaElement).value,
  ).toBe("Отмена по обращению");
  expect(
    (screen.getByRole("button", { name: /Вернуть 800/ }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});
it("пока возврат обрабатывается, второй из таблицы не запустить", async () => {
  const refund = {
    id: "refund-1",
    amount: "800",
    status: "pending",
    reason: "Повторная оплата",
    createdAt: "2026-11-29T12:00:00Z",
  };
  vi.mocked(fetch).mockResolvedValue({
    json: async () => ({
      success: true,
      data: [{ ...payment, refunds: [refund] }],
      meta: { page: 1, total: 1 },
    }),
  } as Response);
  render(<PaymentsTable webhookUrl="" configured />);
  const button = await screen.findByRole("button", {
    name: "Возврат обрабатывается",
  });
  expect((button as HTMLButtonElement).disabled).toBe(true);
});
