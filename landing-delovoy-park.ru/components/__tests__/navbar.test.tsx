// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const session = vi.hoisted(() => ({ role: "USER" }));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ status: "authenticated", data: { user: { name: "Иван", role: session.role } } }),
  signOut: vi.fn(),
}));

import { Navbar } from "../navbar";

afterEach(cleanup);

describe("Navbar", () => {
  it.each([
    ["SUPERADMIN", "Админ-панель"],
    ["ADMIN", "Админ-панель"],
    ["MANAGER", "Админ-панель"],
    ["USER", "Личный кабинет"],
  ])("%s видит «%s»", (role, label) => {
    session.role = role;
    render(<Navbar />);
    fireEvent.click(screen.getByRole("button", { name: /Иван/ }));
    expect(screen.getByRole("link", { name: label })).toBeTruthy();
  });

  it("меню сообщает о раскрытии, закрывается по Escape и возвращает фокус", () => {
    render(<Navbar />);
    const button = screen.getByRole("button", { name: /Иван/ });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  });
});
