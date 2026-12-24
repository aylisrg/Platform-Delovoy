// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
vi.mock("@/components/admin/header", () => ({ AdminHeader: () => null }));
import RecurringPage from "../page";

const row = (n: number, overrides = {}) => ({
  id: `rec-${n}`, name: `Подписка ${n}`, description: "Старое описание", category: "TELEPHONY",
  frequency: "MONTHLY", amount: "100", currency: "RUB", serviceUrl: "https://example.com",
  startDate: "2026-01-01T00:00:00.000Z", nextBillingDate: "2026-02-01T00:00:00.000Z",
  isActive: true, createdAt: "2026-01-01T00:00:00.000Z", ...overrides,
});
const json = (body: unknown) => ({ json: async () => body }) as Response;

let rows: ReturnType<typeof row>[];
let change: () => Promise<Response>;

beforeEach(() => {
  rows = [row(1)];
  change = async () => json({ success: true, data: {} });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) return change();
    const query = new URL(url, "http://localhost").searchParams;
    const page = Number(query.get("page") ?? 1);
    const limit = Number(query.get("limit") ?? 20);
    return json({ success: true, data: rows.slice((page - 1) * limit, page * limit), meta: { page, total: rows.length } });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const lastChange = () =>
  JSON.parse(String(vi.mocked(fetch).mock.calls.find(([, init]) => init?.method)![1]!.body));

it("итоги считаются по всем подпискам, а не по первой странице", async () => {
  rows = Array.from({ length: 70 }, (_, i) => row(i + 1));
  render(<RecurringPage />);
  expect(await screen.findByText("Подписка 70")).toBeTruthy();
  expect(screen.getByText("70")).toBeTruthy();
  expect(screen.getByText((text) => text.replace(/\s/g, "") === "7000₽")).toBeTruthy();
});

it("ошибка сохранения: форма остаётся открытой с введённым и причиной", async () => {
  change = async () => json({ success: false, error: { message: "Сумма не может быть отрицательной" } });
  render(<RecurringPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Изменить" }));
  fireEvent.change(screen.getByDisplayValue("Подписка 1"), { target: { value: "Новое имя" } });
  fireEvent.click(screen.getByRole("button", { name: "Обновить" }));

  expect((await screen.findByRole("alert")).textContent).toBe("Сумма не может быть отрицательной");
  expect(screen.getByDisplayValue("Новое имя")).toBeTruthy();
});

it("очищенные описание и ссылка уходят как null", async () => {
  render(<RecurringPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Изменить" }));
  fireEvent.change(screen.getByDisplayValue("Старое описание"), { target: { value: "" } });
  fireEvent.change(screen.getByDisplayValue("https://example.com"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "Обновить" }));

  await waitFor(() => expect(screen.queryByRole("button", { name: "Обновить" })).toBeNull());
  expect(lastChange()).toMatchObject({ description: null, serviceUrl: null });
});

it("не удалось приостановить — страница об этом говорит", async () => {
  change = async () => { throw new TypeError("offline"); };
  render(<RecurringPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Активна" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Нет связи");
});
