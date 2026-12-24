// @vitest-environment jsdom
//
// Очищенное поле либо сохраняется пустым, либо форма говорит, что так нельзя, —
// но не делает вид, что сохранила.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

import { ResourceEditor } from "../../gazebos/resource-editor";
import { TableEditor } from "../../ps-park/table-editor";
import { NotificationRecipientsForm } from "../../modules/notification-recipients-form";

const patchBody = () => JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string);

beforeEach(() => {
  refresh.mockClear();
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const gazebo = { id: "g-1", name: "Беседка 1", description: "У пруда", capacity: 8, pricePerHour: 1250, isActive: true, metadata: null };

it("беседка: описание можно стереть, цена — любая до рубля", async () => {
  render(<ResourceEditor resource={gazebo} />);
  fireEvent.click(screen.getByText("Изменить"));
  fireEvent.change(screen.getByDisplayValue("У пруда"), { target: { value: "" } });
  const price = screen.getAllByDisplayValue("1250")[0] as HTMLInputElement;
  fireEvent.change(price, { target: { value: "1275" } });
  expect(price.validity.valid).toBe(true);
  fireEvent.click(screen.getByText("Сохранить"));

  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(patchBody()).toMatchObject({ description: "", pricePerHour: 1275 });
});

it("беседка: пустая вместимость — ошибка, а не мнимое сохранение", async () => {
  render(<ResourceEditor resource={gazebo} />);
  fireEvent.click(screen.getByText("Изменить"));
  fireEvent.change(screen.getByDisplayValue("8"), { target: { value: "" } });
  fireEvent.click(screen.getByText("Сохранить"));

  expect(await screen.findByText("Укажите вместимость")).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it("стол: пустая цена — ошибка, а не мнимое сохранение", async () => {
  render(<TableEditor table={{ id: "t-1", name: "Стол 1", capacity: 4, pricePerHour: 450, isActive: true }} />);
  fireEvent.click(screen.getByText("Изменить"));
  const price = screen.getByDisplayValue("450") as HTMLInputElement;
  expect(price.validity.valid).toBe(true);
  fireEvent.change(price, { target: { value: "" } });
  fireEvent.click(screen.getByText("Сохранить"));

  expect(await screen.findByText("Укажите цену в час")).toBeTruthy();
  expect(fetch).not.toHaveBeenCalled();
});

it("получатели уведомлений: обрыв сети показан как ошибка сохранения", async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError("offline"));
  render(<NotificationRecipientsForm slug="cafe" recipients={[]} />);
  fireEvent.click(screen.getByText("Сохранить"));
  expect(await screen.findByText(/Не удалось сохранить/)).toBeTruthy();
});
