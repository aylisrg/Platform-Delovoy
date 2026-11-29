// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { MenuList } from "../menu-list";
import type { CafeMenuItem } from "@/modules/cafe/types";
vi.mock("@/lib/metrika", () => ({ reachGoal: vi.fn() }));
vi.mock("@/lib/funnel-beacon", () => ({ sendFunnelBeacon: vi.fn() }));
const items = [
  {
    id: "coffee",
    name: "Капучино",
    category: "Кофе",
    price: 200,
    description: "Кофе с молоком",
    imageUrl: null,
    isAvailable: true,
  },
] as unknown as CafeMenuItem[];
function show() {
  render(
    <MenuList
      items={items}
      categories={["Кофе"]}
      paymentsEnabled={false}
      receiptsRequired={false}
      defaultEmail=""
    />,
  );
}
beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("restores quantities, filters menu and opens a separate cart", async () => {
  localStorage.setItem(
    "cafe-cart-v1",
    JSON.stringify([{ menuItemId: "coffee", quantity: 2 }]),
  );
  show();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(
    screen.getByRole("button", { name: "Корзина · 2 · 400 ₽" }),
  ).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Поиск в меню"), {
    target: { value: "нет такого" },
  });
  expect(screen.queryByText("Капучино")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Корзина · 2 · 400 ₽" }));
  expect(within(screen.getByRole("dialog")).getByText("Капучино")).toBeTruthy();
});
it("requires an office for delivery, preserves failed checkout and omits office for pickup", async () => {
  vi.mocked(fetch)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      ok: true,
      json: async () => ({ success: true, data: { id: "order123456" } }),
    } as Response);
  show();
  fireEvent.click(screen.getByRole("button", { name: "В корзину: Капучино" }));
  fireEvent.click(screen.getByRole("button", { name: /Корзина · 1/ }));
  fireEvent.click(screen.getByLabelText("Доставка в офис"));
  fireEvent.click(screen.getByRole("button", { name: "Оформить заказ" }));
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Корпус и номер офиса"), {
    target: { value: "2, 201" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Оформить заказ" }));
  await screen.findByText("Ошибка сети");
  expect(within(screen.getByRole("dialog")).getByText("Капучино")).toBeTruthy();
  fireEvent.click(screen.getByLabelText("Самовывоз из кафе"));
  fireEvent.click(screen.getByRole("button", { name: "Оформить заказ" }));
  await screen.findByText("Заказ создан!");
  const payload = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body));
  expect(payload.deliveryTo).toBeUndefined();
  expect(payload.items).toEqual([{ menuItemId: "coffee", quantity: 1 }]);
});
