// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ModuleSettings } from "../module-settings";
import { GazeboTelegramChannelForm } from "../../gazebos/telegram-channel-form";
import { GazeboPublicBookingToggle } from "../../gazebos/public-booking-toggle";
import { PSParkTelegramChannelForm } from "../../ps-park/telegram-channel-form";

const FIELDS = [
  { key: "openHour", label: "Час открытия", type: "number" as const, min: 0, max: 23 },
  { key: "noShowThresholdMinutes", label: "Порог неявки", type: "number" as const, min: 1, max: 1440 },
];
const CONFIG = {
  openHour: 11,
  publicBookingEnabled: true,
  telegramChannelEnabled: true,
  telegramChannelId: "-100",
};
const json = (body: unknown) => ({ json: async () => body }) as Response;
const patches = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "PATCH");

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => json({ success: true, data: CONFIG })));
});
afterEach(() => {
  vi.unstubAllGlobals();
  cleanup();
});

describe("ModuleSettings", () => {
  it("сохраняет только свои поля: чужие ключи конфига не перезаписываются старым снимком", async () => {
    render(<ModuleSettings moduleSlug="gazebos" fields={FIELDS} />);
    fireEvent.change(await screen.findByLabelText("Час открытия"), { target: { value: "10" } });
    fireEvent.click(screen.getByText("Сохранить"));

    expect(await screen.findByText("Настройки сохранены")).toBeTruthy();
    expect(JSON.parse(patches()[0][1]!.body as string)).toEqual({ openHour: 10 });
  });

  it("очищенное поле — понятная ошибка, а не NaN на сервер", async () => {
    render(<ModuleSettings moduleSlug="gazebos" fields={FIELDS} />);
    fireEvent.change(await screen.findByLabelText("Час открытия"), { target: { value: "" } });
    fireEvent.click(screen.getByText("Сохранить"));

    expect((await screen.findByRole("alert")).textContent).toContain("«Час открытия»");
    expect(patches()).toHaveLength(0);
  });

  it("при сбое загрузки формы нет, есть повтор", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ success: false }));
    render(<ModuleSettings moduleSlug="gazebos" fields={FIELDS} />);

    fireEvent.click(await screen.findByText("Повторить загрузку"));
    expect(((await screen.findByLabelText("Час открытия")) as HTMLInputElement).value).toBe("11");
  });
});

describe.each([
  ["беседки", GazeboTelegramChannelForm],
  ["Плей Парк", PSParkTelegramChannelForm],
])("Telegram-канал: %s", (_name, Form) => {
  it.each([
    ["ответ с ошибкой", async () => json({ success: false })],
    ["обрыв сети", async () => { throw new Error("offline"); }],
  ])("%s — форму не показывает, чтобы пустое не сохранили поверх настоящего", async (_case, reply) => {
    vi.mocked(fetch).mockImplementationOnce(reply);
    render(<Form />);

    expect((await screen.findByRole("alert")).textContent).toContain("Не удалось загрузить");
    expect(screen.queryByText("Сохранить")).toBeNull();

    fireEvent.click(screen.getByText("Повторить загрузку"));
    await waitFor(() => expect(screen.getByDisplayValue("-100")).toBeTruthy());
  });
});

describe("Переключатель брони с сайта", () => {
  it("при сбое загрузки не утверждает, что бронь включена", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ success: false }));
    render(<GazeboPublicBookingToggle />);

    expect((await screen.findByRole("alert")).textContent).toContain("Не удалось узнать");
    expect(screen.queryByText("Публичная бронь включена")).toBeNull();
    expect(screen.queryByText("Отключить")).toBeNull();
  });
});
