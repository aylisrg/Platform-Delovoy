// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "pay1" }) }));
import PaymentWaitPage from "../page";

function show(data: Record<string, unknown>) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    status: 200,
    json: async () => ({ success: true, data: { id: "pay1", confirmationUrl: null, order: null, ...data } }),
  }));
  render(<PaymentWaitPage />);
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("беседку оплатили после отмены: страница не обещает бронь и даёт телефон", async () => {
  show({ status: "SUCCEEDED", moduleSlug: "gazebos", reservationStatus: "CANCELLED" });
  expect(await screen.findByText("Оплата получена, бронь отменена")).toBeTruthy();
  expect(screen.getByText(/деньги вернёт администратор/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "+7 (926) 900-81-20" }).getAttribute("href")).toBe("tel:+79269008120");
  expect(screen.queryByText(/Бронирование подтверждено/)).toBeNull();
});

it("подтверждённая беседка ведёт в «Мои бронирования», а не в Плей Парк", async () => {
  show({ status: "SUCCEEDED", moduleSlug: "gazebos", reservationStatus: "CONFIRMED" });
  expect((await screen.findByRole("link", { name: "Мои бронирования" })).getAttribute("href")).toBe("/dashboard");
  expect(screen.queryByText(/Плей Парк/)).toBeNull();
});

it("предоплата Плей Парка: тексты и ссылка прежние", async () => {
  show({ status: "SUCCEEDED", moduleSlug: "ps-park", reservationStatus: "CONFIRMED" });
  expect((await screen.findByRole("link", { name: "Вернуться в Плей Парк" })).getAttribute("href")).toBe("/ps-park");
});

it("оплачен отменённый заказ кафе: не «Оплачено!», а телефон для возврата", async () => {
  const order = { orderNumber: "ER1XYZ", deliveryTo: null, items: [] };
  show({ status: "SUCCEEDED", moduleSlug: "cafe", order: { ...order, cancelled: true } });
  expect(await screen.findByText("Оплата получена, заказ отменён")).toBeTruthy();
  expect(screen.getByText(/ER1XYZ отменён\. Деньги вернёт администратор/)).toBeTruthy();
  expect(screen.getByRole("link", { name: "+7 (915) 269-85-07" }).getAttribute("href")).toBe("tel:+79152698507");
  expect(screen.queryByText("Оплачено!")).toBeNull();

  cleanup();
  show({ status: "SUCCEEDED", moduleSlug: "cafe", order });
  expect(await screen.findByText("Оплачено!")).toBeTruthy();
});
