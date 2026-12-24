// @vitest-environment jsdom
//
// QA BUG-1: пояснение к передаче кассы рисовалось только внутри баннера
// расхождения. Если исправленная сумма сошлась с расчётной, обязательная
// причина коррекции сохранялась в БД и журнале, но пропадала со всех экранов.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("next-auth/react", () => ({ signOut: vi.fn() }));

import { ShiftPanel } from "../shift-panel";
import type { ShiftHandoverRecord } from "@/modules/ps-park/types";

const report = {
  date: "2026-08-14",
  totalSessions: 4,
  cashTotal: 50000,
  cardTotal: 12000,
  totalRevenue: 62000,
  cashCount: 3,
  cardCount: 1,
  transactions: [],
};

function renderPanel(handover: ShiftHandoverRecord) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      json: async () => ({
        success: true,
        data: {
          shift: {
            id: "shift-1",
            date: "2026-08-14",
            status: "CLOSED",
            openedAt: "2026-08-14T08:00:00.000Z",
            openedById: "mgr-1",
            openedByName: "Аня",
            closedAt: "2026-08-14T22:00:00.000Z",
            closedById: "mgr-1",
            closedByName: "Аня",
            notes: null,
            cashTotal: 50000,
            cardTotal: 12000,
            handover,
          },
          report,
        },
      }),
    }))
  );
  render(<ShiftPanel date="2026-08-14" />);
}

const base: ShiftHandoverRecord = {
  at: "2026-08-14T23:00:00.000Z",
  amount: 50000,
  discrepancy: 0,
  byId: "mgr-1",
  byName: "Аня",
  to: "Иванова О. П.",
  note: null,
  correctedAt: null,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ShiftPanel — сводка передачи кассы", () => {
  it("показывает причину коррекции, когда суммы сошлись", async () => {
    renderPanel({
      ...base,
      note: "Ошиблись при вводе, пересчитали",
      correctedAt: "2026-08-15T09:00:00.000Z",
    });

    expect(await screen.findByText(/Ошиблись при вводе, пересчитали/)).toBeTruthy();
    expect(screen.getByText(/Запись исправлена/)).toBeTruthy();
    // Баннера расхождения быть не должно — суммы сошлись.
    expect(screen.queryByText(/Расхождение с расчётной суммой/)).toBeNull();
  });

  it("при расхождении причина остаётся в баннере и не дублируется", async () => {
    renderPanel({ ...base, amount: 48000, discrepancy: -2000, note: "Недостача" });

    const banner = await screen.findByText(/Расхождение с расчётной суммой/);
    expect(banner.textContent).toContain("Недостача");
    expect(screen.getAllByText(/Недостача/)).toHaveLength(1);
  });

  it("без пояснения лишней пустой строки не рисует", async () => {
    renderPanel(base);

    await waitFor(() => expect(screen.getByText(/Передано в бухгалтерию/)).toBeTruthy());
    expect(screen.queryByText(/Запись исправлена/)).toBeNull();
  });
});

describe("ShiftPanel — прошлая смена, свежие итоги, ошибки загрузки", () => {
  const TODAY = "2026-12-24";
  const YESTERDAY = "2026-12-23";
  const shift = (date: string, over: Record<string, unknown> = {}) => ({
    id: `shift-${date}`,
    date,
    status: "OPEN",
    openedAt: `${date}T08:00:00.000Z`,
    openedById: "mgr-1",
    openedByName: "Аня",
    closedAt: null,
    closedById: null,
    closedByName: null,
    notes: null,
    cashTotal: 0,
    cardTotal: 0,
    handover: null,
    ...over,
  });
  const dayReport = (total: number) => ({
    ...report,
    totalSessions: total > 0 ? 1 : 0,
    cashTotal: total,
    cardTotal: 0,
    totalRevenue: total,
  });

  /** Мини-сервер смен: POST меняет состояние, GET отдаёт его. */
  function stubServer(days: Record<string, { shift: ReturnType<typeof shift> | null; total: number }>) {
    const posts: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          const body = JSON.parse(init.body as string);
          posts.push(body);
          const day = days[body.date];
          if (body.action === "close") {
            day.shift = { ...day.shift!, status: "CLOSED", closedAt: `${body.date}T21:00:00.000Z` as never, closedByName: "Аня" as never, cashTotal: day.total };
          }
          if (body.action === "handover") {
            day.shift = { ...day.shift!, handover: { ...base, amount: body.amount } as never };
          }
          return { json: async () => ({ success: true, data: day.shift }) };
        }
        const date = new URL(url, "http://x").searchParams.get("date")!;
        const previous = Object.keys(days)
          .filter((d) => d < date)
          .map((d) => days[d].shift)
          .find((s) => s && (s.status === "OPEN" || (!s.handover && s.cashTotal > 0)));
        return {
          json: async () => ({
            success: true,
            data: { shift: days[date].shift, report: dayReport(days[date].total), previous: previous ?? null },
          }),
        };
      })
    );
    return posts;
  }

  it("вчерашнюю незакрытую смену видно, её можно сдать и передать выручку", async () => {
    const posts = stubServer({
      [YESTERDAY]: { shift: shift(YESTERDAY), total: 5000 },
      [TODAY]: { shift: null, total: 0 },
    });
    render(<ShiftPanel date={TODAY} />);

    expect(await screen.findByText(/23-12-2026 · Смена открыта/)).toBeTruthy();
    fireEvent.click(screen.getByText("Сдать смену"));
    await screen.findByText("Сдать смену за 23-12-2026");
    fireEvent.click(screen.getAllByText("Сдать смену").at(-1)!);

    fireEvent.click(await screen.findByText(/Передать в бухгалтерию/));
    fireEvent.change(screen.getByLabelText(/Кому передали/), { target: { value: "Иванова" } });
    fireEvent.click(screen.getByText("Записать передачу"));

    await waitFor(() => expect(screen.queryByText(/23-12-2026/)).toBeNull());
    expect(posts).toMatchObject([
      { action: "close", date: YESTERDAY },
      { action: "handover", date: YESTERDAY, amount: 5000 },
    ]);
    expect(screen.getByText("Принять смену")).toBeTruthy();
  });

  it("перед сдачей перечитывает итоги: выручка выросла с открытия страницы", async () => {
    const days = { [TODAY]: { shift: shift(TODAY), total: 1000 } };
    stubServer(days);
    render(<ShiftPanel date={TODAY} />);
    await screen.findByText(/Смена открыта/);

    days[TODAY].total = 7000;
    fireEvent.click(screen.getByText("Сдать смену"));

    const dialogTotal = await screen.findByText(/Итого за смену/);
    expect(dialogTotal.textContent?.replace(/\s/g, "")).toContain("7000₽");
  });

  it("ошибка загрузки — не «Смена не открыта»", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ success: false }) })));
    render(<ShiftPanel date={TODAY} />);

    expect((await screen.findByRole("alert")).textContent).toContain("Не удалось загрузить смену");
    expect(screen.queryByText("Принять смену")).toBeNull();

    stubServer({ [TODAY]: { shift: null, total: 0 } });
    fireEvent.click(screen.getByText("Повторить загрузку"));
    expect(await screen.findByText("Смена не открыта")).toBeTruthy();
  });
});
