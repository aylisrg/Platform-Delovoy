import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { bookingWindows, registerGazeboHandlers } from "../gazebos";

type Handler = (ctx: unknown) => Promise<void>;

function collectHandlers() {
  const commands = new Map<string, Handler>();
  const callbacks: Array<{ pattern: RegExp | string; handler: Handler }> = [];
  const fakeBot = {
    command: (name: string, handler: Handler) => commands.set(name, handler),
    callbackQuery: (pattern: RegExp | string, handler: Handler) =>
      callbacks.push({ pattern, handler }),
  };
  registerGazeboHandlers(fakeBot as never);
  return { commands, callbacks };
}

function makeCtx(overrides: Record<string, unknown> = {}) {
  return {
    reply: vi.fn().mockResolvedValue(undefined),
    editMessageText: vi.fn().mockResolvedValue(undefined),
    answerCallbackQuery: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

function jsonResponse(body: unknown) {
  return { json: async () => body } as Response;
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// #534: availability.resource.name — админский ввод (название беседки),
// сообщение уходит с parse_mode:"HTML".
describe("gz_date callback — экранирование resource.name (#534)", () => {
  it("экранирует resource.name перед подстановкой в HTML-сообщение", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse({
        success: true,
        data: {
          minBookingHours: 1,
          resources: [
            {
              resource: { name: "<b>Беседка</b><script>alert(1)</script>" },
              slots: [{ startTime: "10:00", endTime: "11:00", isAvailable: true }],
            },
          ],
        },
      })
    );

    const { callbacks } = collectHandlers();
    const handler = callbacks.find((c) => c.pattern.toString().includes("gz_date"))!.handler;
    const ctx = makeCtx({ match: [":gz_date:res-1:2099-09-01", "res-1", "2099-09-01"] });

    await handler(ctx);

    expect(ctx.editMessageText).toHaveBeenCalledOnce();
    const [text, opts] = (ctx.editMessageText as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(opts).toMatchObject({ parse_mode: "HTML" });
    expect(text).toContain("&lt;b&gt;Беседка&lt;/b&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(text).not.toContain("<script>alert(1)</script>");
  });
});

/** Нажатие кнопки: ищем обработчик по callback_data так же, как grammY. */
async function press(callbacks: ReturnType<typeof collectHandlers>["callbacks"], data: string, ctx = makeCtx()) {
  for (const { pattern, handler } of callbacks) {
    const match = typeof pattern === "string" ? (pattern === data ? [data] : null) : data.match(pattern);
    if (!match) continue;
    await handler(Object.assign(ctx, { match, from: { id: 42, first_name: "Гость" } }));
    return ctx;
  }
  throw new Error(`Нет обработчика для ${data}`);
}

type Button = { text: string; callback_data?: string; url?: string };
function lastMessage(ctx: ReturnType<typeof makeCtx>) {
  const [text, opts] = (ctx.editMessageText as ReturnType<typeof vi.fn>).mock.calls.at(-1)!;
  return { text: text as string, buttons: (opts?.reply_markup?.inline_keyboard ?? []).flat() as Button[] };
}

const RESOURCE = "cmabcdefghijklmnopqrstuvw";
const hourSlots = (from: number, to: number, busy: number[] = []) =>
  Array.from({ length: to - from }, (_, i) => ({
    startTime: `${String(from + i).padStart(2, "0")}:00`,
    endTime: `${String(from + i + 1).padStart(2, "0")}:00`,
    isAvailable: !busy.includes(from + i),
  }));

describe("бронь беседки через бота", () => {
  it("проводит от даты до брони: время не режется по двоеточию, уходит то, что выбрал гость", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({
        success: true,
        data: { minBookingHours: 4, resources: [{ resource: { name: "Беседка 1" }, slots: hourSlots(8, 23, [12]) }] },
      })
    );
    const { callbacks } = collectHandlers();

    const dates = lastMessage(await press(callbacks, `gz_date:${RESOURCE}:2099-12-25`));
    const slot = dates.buttons.find((b) => b.text === "13:00 — 17:00")!;
    expect(dates.buttons.some((b) => b.text === "10:00 — 14:00")).toBe(false); // 12:00 занято
    expect(Buffer.byteLength(slot.callback_data!)).toBeLessThanOrEqual(64);

    const confirm = lastMessage(await press(callbacks, slot.callback_data!));
    expect(confirm.text).toContain("25 декабря");
    expect(confirm.text).toContain("13:00 — 17:00");

    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ success: true, data: { id: "bk-1", manageUrl: "https://delovoy-park.ru/booking/tok" } })
    );
    const book = confirm.buttons.find((b) => b.callback_data?.startsWith("gz_book:"))!;
    const done = lastMessage(await press(callbacks, book.callback_data!));

    const body = JSON.parse(String((vi.mocked(fetch).mock.calls[1][1] as RequestInit).body));
    expect(body).toMatchObject({
      moduleSlug: "gazebos",
      resourceId: RESOURCE,
      date: "2099-12-25",
      startTime: "13:00",
      endTime: "17:00",
    });
    expect(done.buttons.some((b) => b.url === "https://delovoy-park.ru/booking/tok")).toBe(true);
  });

  it("не ставит кнопку с не-https адресом: Telegram отклонил бы сообщение после созданной брони", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      jsonResponse({ success: true, data: { id: "bk-1", manageUrl: "http://localhost:3000/booking/tok" } })
    );
    const { callbacks } = collectHandlers();
    const done = lastMessage(await press(callbacks, `gz_book:${RESOURCE}:2099-12-25:13:00:17:00`));
    expect(done.text).toContain("Бронирование создано");
    expect(done.buttons.every((b) => !b.url)).toBe(true);
  });

  it("не предлагает сегодня уже начавшееся время", () => {
    const now = new Date("2026-12-24T11:30:00Z"); // 14:30 МСК
    expect(bookingWindows(hourSlots(12, 18), 2, "2026-12-24", now).map((w) => w.startTime)).toEqual(["15:00", "16:00"]);
  });
});
