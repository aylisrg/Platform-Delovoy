// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "u" } } }) }));
vi.mock("@/components/ui/office-combobox", () => ({ OfficeCombobox: () => null }));

import { FeedbackButton } from "../feedback-button";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ success: true }) })));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const open = () => fireEvent.click(screen.getByRole("button", { name: "Обратная связь" }));

describe("FeedbackButton", () => {
  it("окно — диалог с названием, закрывается по Escape", () => {
    render(<FeedbackButton />);
    open();
    expect(screen.getByRole("dialog", { name: "Обратная связь" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("таймер после отправки не закрывает заново открытое окно", async () => {
    render(<FeedbackButton />);
    open();
    fireEvent.change(screen.getByLabelText("Описание"), { target: { value: "Сломалась кнопка" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    });
    expect(screen.getByRole("status").textContent).toContain("Обращение отправлено");

    fireEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    open();
    await act(async () => vi.advanceTimersByTime(3_000));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect((screen.getByLabelText("Описание") as HTMLTextAreaElement).value).toBe("");
  });

  it("о несохранённом снимке говорит и не закрывает окно само", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ json: async () => ({ success: true, data: { screenshotFailed: true } }) })),
    );
    render(<FeedbackButton />);
    open();
    fireEvent.change(screen.getByLabelText("Описание"), { target: { value: "Сломалась кнопка" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
    });
    await act(async () => vi.advanceTimersByTime(5_000));
    expect(screen.getByRole("status").textContent).toContain("Снимок экрана не сохранился");
  });
});
