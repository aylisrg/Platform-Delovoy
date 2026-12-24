// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("../merge-dialog", () => ({ MergeDialog: () => null }));

import { ClientForm } from "../client-form";
import { ClientProfile } from "../client-profile";
import { ClientsList } from "../clients-list";

const json = (data: unknown) => ({ json: async () => ({ success: true, data }) });
const urls = () => vi.mocked(fetch).mock.calls.map((c) => String(c[0]));

const client = {
  id: "c1",
  name: "Анна",
  email: "a@x.ru",
  phone: "+79990000000",
  image: null,
  telegramId: null,
  vkId: null,
  birthday: null,
  notes: "аллергия",
  createdAt: "2026-01-01T00:00:00.000Z",
  modulesUsed: [],
  totalSpent: 0,
  bookingCount: 0,
  orderCount: 0,
  lastActivityAt: null,
  authProviders: [],
  bookings: [],
  orders: [],
  activityTimeline: [],
  spendingByMonth: [],
};

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => json(client)));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ClientProfile", () => {
  it("берёт карточку из /api/clients и перечитывает её после правки", async () => {
    render(<ClientProfile clientId="c1" backHref="/admin/ps-park/clients" />);
    await screen.findByText("Анна");
    expect(urls()).toEqual(["/api/clients/c1"]);
    expect(screen.queryByText("Объединить")).toBeNull();
    expect(screen.getByText("← Все клиенты").getAttribute("href")).toBe("/admin/ps-park/clients");

    vi.mocked(fetch).mockImplementation(async () => json({ ...client, name: "Анна Иванова" }) as never);
    fireEvent.click(screen.getByText("Редактировать"));
    fireEvent.change(screen.getByDisplayValue("Анна"), { target: { value: "Анна Иванова" } });
    fireEvent.click(screen.getByText("Сохранить"));

    expect(await screen.findByText("Анна Иванова")).toBeTruthy();
  });
});

describe("ClientForm", () => {
  it("при правке отправляет только изменённые поля", async () => {
    render(<ClientForm mode="edit" initial={client} />);
    fireEvent.change(screen.getByDisplayValue("аллергия"), { target: { value: "" } });
    fireEvent.click(screen.getByText("Сохранить"));

    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1]!.body as string)).toEqual({ notes: null });
  });
});

describe("ClientsList", () => {
  it("не запрашивает первую страницу повторно и листает в порядке сервера", async () => {
    vi.mocked(fetch).mockImplementation(async () => json({ clients: [], total: 60 }) as never);
    render(<ClientsList initialClients={[client]} initialTotal={60} sortBy="createdAt" />);
    expect(fetch).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("След →"));
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(urls()[0]).toContain("sortBy=createdAt");
    expect(urls()[0]).toContain("offset=50");
  });
});
