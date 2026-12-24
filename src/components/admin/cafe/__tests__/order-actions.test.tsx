// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
import { OrderActions } from "../order-actions";

afterEach(cleanup);

it("отмена оплаченного заказа предупреждает, что деньги возвращают отдельно", () => {
  render(<OrderActions orderId="order1xyz" currentStatus="NEW" paidOnline />);
  fireEvent.click(screen.getByRole("button", { name: "Отменить" }));
  expect(screen.getByText(/Заказ оплачен онлайн/)).toBeTruthy();
});

it("неоплаченный заказ отменяется без разговора о деньгах", () => {
  render(<OrderActions orderId="order1xyz" currentStatus="NEW" paidOnline={false} />);
  fireEvent.click(screen.getByRole("button", { name: "Отменить" }));
  expect(screen.queryByText(/Заказ оплачен онлайн/)).toBeNull();
});

it("готовый заказ отменить нельзя — кнопки нет", () => {
  render(<OrderActions orderId="order1xyz" currentStatus="READY" paidOnline={false} />);
  expect(screen.queryByRole("button", { name: "Отменить" })).toBeNull();
});
