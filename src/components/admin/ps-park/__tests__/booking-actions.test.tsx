// @vitest-environment jsdom
//
// #436: роуты /checkin и /no-show существовали и были покрыты сервис-тестами,
// но ни одна кнопка UI их не вызывала — статус CHECKED_IN был недостижим
// вручную. Эти тесты гоняют реальный DOM (jsdom + @testing-library/react).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const refreshMock = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
}));

import { BookingActions } from "../booking-actions";
import type { BookingStatus } from "@prisma/client";

function renderActions(currentStatus: BookingStatus) {
  render(
    <BookingActions
      bookingId="booking-1"
      currentStatus={currentStatus}
      clientName="Иван Петров"
      resourceName="Стол №1"
      timeLabel="01.09.2026, 10:00–12:00"
    />
  );
}

function jsonResponse(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body } as Response;
}

describe("BookingActions (ps-park) — Заехал / Не пришёл (#436)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    refreshMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
  });

  it("«Заехал» шлёт POST на выделенный роут /checkin для подтверждённой брони", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ success: true, data: { id: "booking-1", status: "CHECKED_IN" } })
    );

    renderActions("CONFIRMED");
    fireEvent.click(screen.getByText("Заехал"));

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/ps-park/bookings/booking-1/checkin");
    expect((options as RequestInit).method).toBe("POST");
    expect((options as RequestInit).body).toBeUndefined();
  });

  // NO_SHOW-бронь не входит в ACTIVE_BOOKING_STATUSES и не видна в
  // расписании — единственное место, где до неё можно дотянуться, это
  // история броней, которая рендерит именно этот компонент.
  it("«Заехал» доступен и для NO_SHOW — поздний заезд опоздавшего гостя из истории брони", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ success: true, data: { id: "booking-1", status: "CHECKED_IN" } })
    );

    renderActions("NO_SHOW");
    fireEvent.click(screen.getByText("Заехал"));

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe("/api/ps-park/bookings/booking-1/checkin");
  });

  it("показывает BOOKING_CONFLICT, если стол успели пересдать при позднем заезде", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(
        { success: false, error: { code: "BOOKING_CONFLICT", message: "Стол уже занят другой бронью" } },
        false,
        422
      )
    );

    renderActions("NO_SHOW");
    fireEvent.click(screen.getByText("Заехал"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Стол уже занят другой бронью");
    expect(refreshMock).not.toHaveBeenCalled();
  });

  it("«Не пришёл» шлёт POST на выделенный роут /no-show", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({ success: true, data: { id: "booking-1", status: "NO_SHOW" } })
    );

    renderActions("CONFIRMED");
    fireEvent.click(screen.getByText("Не пришёл"));

    await waitFor(() => expect(refreshMock).toHaveBeenCalled());
    const [url, options] = vi.mocked(fetch).mock.calls[0];
    expect(url).toBe("/api/ps-park/bookings/booking-1/no-show");
    expect((options as RequestInit).method).toBe("POST");
  });

  it("«Не пришёл» недоступен для уже заехавшего гостя", () => {
    renderActions("CHECKED_IN");

    expect(screen.queryByText("Не пришёл")).toBeNull();
  });

  it("не показывает «Заехал»/«Не пришёл» для брони, ожидающей подтверждения", () => {
    renderActions("PENDING");

    expect(screen.queryByText("Заехал")).toBeNull();
    expect(screen.queryByText("Не пришёл")).toBeNull();
  });
});

describe("BookingActions (ps-park) — повторные клики", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
  });

  it("пока запрос в пути, быстрые кнопки заблокированы", async () => {
    let respond!: (r: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => { respond = resolve; })));

    render(<BookingActions bookingId="booking-1" currentStatus="CONFIRMED" />);
    fireEvent.click(screen.getByText("Заехал"));
    fireEvent.click(screen.getByText("Заехал"));
    fireEvent.click(screen.getByText("Не пришёл"));

    expect(fetch).toHaveBeenCalledTimes(1);
    respond({ ok: true, status: 200, json: async () => ({ success: true, data: {} }) } as Response);
    await waitFor(() => expect((screen.getByText("Заехал") as HTMLButtonElement).disabled).toBe(false));
  });
});
