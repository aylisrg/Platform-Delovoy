// @vitest-environment jsdom
//
// Один источник бейджей и один поток событий на админку, пауза на скрытой
// вкладке, обновление при возврате.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/admin/dashboard" }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { role: "ADMIN" } } }), signOut: vi.fn() }));
vi.mock("../theme-toggle", () => ({ ThemeToggle: () => null }));

import { AdminLiveProvider } from "../live-provider";
import { AdminHeader } from "../header";
import { MobileTopBar } from "../mobile-top-bar";
import { Sidebar } from "../sidebar";
import { ServerStatusCard } from "../server-status-card";

class FakeEventSource {
  static all: FakeEventSource[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((msg: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.all.push(this);
  }
  close() {
    this.closed = true;
  }
}
const openStreams = () => FakeEventSource.all.filter((s) => !s.closed);

let log: Record<string, unknown>[];
let statusReply: unknown;
const logRow = (id: string, entityId: string, createdAt: string) => ({
  id, eventType: "booking.created", moduleSlug: "gazebos", entityId, message: `<b>${id}</b>`, createdAt,
});
const calls = (url: string) => vi.mocked(fetch).mock.calls.filter(([u]) => u === url).length;

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { value: state, configurable: true });
  return act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
  });
}
const tick = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

function renderAdmin() {
  return render(
    <AdminLiveProvider>
      <Sidebar />
      <MobileTopBar />
      <AdminHeader title="Беседки" />
    </AdminLiveProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeEventSource.all = [];
  log = [];
  statusReply = { success: false, error: { message: "Нет связи с базой" } };
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    const data: Record<string, unknown> = {
      "/api/admin/permissions/me": { success: true, data: { sections: ["gazebos"] } },
      "/api/admin/badge-counts": { success: true, data: { gazebos: 3 } },
      "/api/admin/notifications": { success: true, data: log },
      "/api/system/status": statusReply,
    };
    return { ok: true, json: async () => data[url] };
  }));
});
afterEach(async () => {
  cleanup();
  await setVisibility("visible");
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("AdminLiveProvider", () => {
  it("меню и колокольчики ПК и телефона питаются одним потоком и одним опросом", async () => {
    renderAdmin();
    await tick();

    expect(openStreams()).toHaveLength(1);
    expect(calls("/api/admin/permissions/me")).toBe(1);
    expect(calls("/api/admin/notifications")).toBe(1);
    expect(calls("/api/admin/badge-counts")).toBe(1);
    expect(screen.getByText("3")).toBeTruthy();

    await tick(30_000);
    expect(calls("/api/admin/badge-counts")).toBe(2);
  });

  it("событие потока видят оба колокольчика, прочтение — тоже общее", async () => {
    renderAdmin();
    await tick();
    act(() => openStreams()[0].onmessage!({
      data: JSON.stringify({ id: "e1", type: "messenger.message.created", moduleSlug: "messenger", entityId: "c1", title: "Сообщение", body: "", timestamp: new Date().toISOString() }),
    }));

    const bells = screen.getAllByLabelText("Уведомления");
    expect(bells.map((b) => b.textContent)).toEqual(["1", "1"]);
    fireEvent.click(bells[1]);
    fireEvent.mouseDown(screen.getAllByText("Сообщение")[1]);
    expect(bells.map((b) => b.textContent)).toEqual(["", ""]);
    expect(screen.getAllByText("Сообщение")).toHaveLength(2);

    fireEvent.mouseDown(document.body);
    expect(screen.queryByText("Сообщение")).toBeNull();
  });

  it("скрытая вкладка молчит, возврат обновляет бейджи и список", async () => {
    renderAdmin();
    await tick();
    await setVisibility("hidden");
    await tick(120_000);
    expect(openStreams()).toHaveLength(0);
    expect(calls("/api/admin/badge-counts")).toBe(1);

    log = [logRow("Бронь", "b1", new Date().toISOString())];
    await setVisibility("visible");
    expect(openStreams()).toHaveLength(1);
    expect(calls("/api/admin/badge-counts")).toBe(2);
    expect(screen.getAllByLabelText("Уведомления").map((b) => b.textContent)).toEqual(["1", "1"]);
  });

  it("с включёнными браузерными уведомлениями поток на скрытой вкладке живёт", async () => {
    const shown = vi.fn();
    vi.stubGlobal("Notification", Object.assign(class { constructor(title: string) { shown(title); } }, { permission: "granted" }));
    renderAdmin();
    await tick();
    await setVisibility("hidden");

    expect(openStreams()).toHaveLength(1);
    openStreams()[0].onmessage!({ data: JSON.stringify({ id: "e1", type: "booking.created", moduleSlug: "gazebos", entityId: "b1", title: "Новая бронь", body: "", timestamp: new Date().toISOString() }) });
    expect(shown).toHaveBeenCalledExactlyOnceWith("Новая бронь");
  });

  it("после обрыва переподключается и добирает пропущенное без дублей", async () => {
    renderAdmin();
    await tick();
    act(() => openStreams()[0].onmessage!({
      data: JSON.stringify({ id: "b1-17", type: "booking.created", moduleSlug: "gazebos", entityId: "b1", title: "Живое", body: "", timestamp: new Date().toISOString() }),
    }));
    act(() => openStreams()[0].onerror!());
    log = [logRow("n2", "b2", new Date().toISOString()), logRow("n1", "b1", new Date().toISOString())];
    await tick(5_000);
    expect(openStreams()).toHaveLength(1);
    act(() => openStreams()[0].onopen!());
    await tick();

    expect(calls("/api/admin/notifications")).toBe(2);
    expect(screen.getAllByLabelText("Уведомления")[0].textContent).toBe("2");
  });
});

describe("ServerStatusCard", () => {
  it("в свёрнутом блоке сервер не опрашивает; ошибка видна", async () => {
    const { container } = render(<details><summary>Состояние</summary><ServerStatusCard /></details>);
    await tick(60_000);
    expect(calls("/api/system/status")).toBe(0);

    const details = container.querySelector("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    await tick();
    expect(calls("/api/system/status")).toBe(1);
    expect(screen.getByRole("alert").textContent).toContain("Нет связи с базой");
  });
});
