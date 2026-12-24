// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next-auth/react", () => ({ signIn: vi.fn() }));
vi.mock("@/components/auth/telegram-polling", () => ({ TelegramSignInBlock: () => null }));

import { signIn } from "next-auth/react";
import { AuthModal } from "../auth-modal";

const onClose = vi.fn();

async function submit(result: Record<string, unknown>) {
  vi.mocked(signIn).mockResolvedValueOnce(result as never);
  render(<AuthModal isOpen onClose={onClose} />);
  if (!screen.queryByPlaceholderText("Email")) {
    for (const label of [/другие способы|другим способом/i, /email/i]) {
      const button = screen.queryAllByRole("button", { name: label })[0];
      if (button) fireEvent.click(button);
    }
  }
  fireEvent.change(await screen.findByPlaceholderText("Email"), { target: { value: "u@e.com" } });
  fireEvent.change(screen.getByPlaceholderText(/Пароль/), { target: { value: "secret-password" } });
  fireEvent.submit(screen.getByPlaceholderText("Email").closest("form")!);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ json: async () => ({ success: true, data: { sent: true } }) }) as Response),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AuthModal — вход по email", () => {
  // next-auth отвечает на неверный пароль 200 и ok: true. Модалка закрывалась и
  // перезагружала страницу, а до письма со ссылкой дело не доходило.
  it("неверный пароль: окно остаётся и уходит письмо со ссылкой", async () => {
    await submit({ ok: true, status: 200, error: "CredentialsSignin", code: "credentials" });

    expect(await screen.findByText(/Пароль не подошёл или аккаунта ещё нет/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0];
    expect(url).toBe("/api/auth/email/send");
    expect(JSON.parse(String(init?.body))).toEqual({ email: "u@e.com", password: "secret-password" });
  });

  it("исчерпан лимит попыток: объясняет и письмо не шлёт", async () => {
    await submit({ ok: true, status: 200, error: "CredentialsSignin", code: "rate_limited" });

    expect(await screen.findByText(/Слишком много попыток входа/)).toBeTruthy();
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("верный пароль закрывает окно", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {}); // jsdom не умеет reload
    await submit({ ok: true, status: 200, error: undefined, url: "/" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
