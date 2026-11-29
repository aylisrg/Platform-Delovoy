// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { SendPreviewButton } from "../send-preview-button";
afterEach(cleanup);
it("makes no request until the channel and recipient have been reviewed", async () => {
  const send = vi.fn().mockResolvedValue(undefined);
  render(
    <SendPreviewButton
      label="Заказы кафе"
      destination="Кухня · -100123"
      onSend={send}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Тест" }));
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByText("Telegram")).toBeTruthy();
  expect(screen.getByText(/Кухня · -100123/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Отправить тест" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(send).toHaveBeenCalledOnce();
});
it("canceling the preview does not send anything", () => {
  const send = vi.fn();
  render(
    <SendPreviewButton label="Брони" destination="Менеджеры" onSend={send} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Тест" }));
  fireEvent.keyDown(document, { key: "Escape" });
  expect(send).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});
