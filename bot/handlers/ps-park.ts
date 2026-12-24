import { Bot, InlineKeyboard } from "grammy";
import type { Context } from "grammy";

import { publicFetch } from "../lib/api";
import { formatDayLong as formatDate, upcomingDates } from "../lib/dates";
import { escapeHtml } from "@/lib/telegram/escape";

type BotContext = Context;

const ONLINE_BOOKING_URL = "https://delovoy-park.ru/ps-park#booking";

/**
 * Register Плей Парк booking handlers.
 */
export function registerPSParkHandlers(bot: Bot<BotContext>) {
  // Menu entry + command
  bot.callbackQuery("menu:ps-park", loadPSList);
  bot.callbackQuery("pspark:list", loadPSList);

  bot.command("ps", async (ctx) => {
    await showPSList(ctx);
  });

  // Select table → show dates
  bot.callbackQuery(/^ps_select:(.+)$/, async (ctx) => {
    const resourceId = ctx.match[1];
    await ctx.answerCallbackQuery();

    const keyboard = new InlineKeyboard();
    for (const { value, label } of upcomingDates(7)) {
      keyboard.text(label, `ps_date:${resourceId}:${value}`).row();
    }
    keyboard.text("← Назад", "pspark:list");

    await ctx.editMessageText("📅 Выберите дату:", { reply_markup: keyboard });
  });

  // Select date → show time slots
  bot.callbackQuery(/^ps_date:(.+):(.+)$/, async (ctx) => {
    const resourceId = ctx.match[1];
    const date = ctx.match[2];
    await ctx.answerCallbackQuery();

    try {
      const res = await publicFetch(
        `/api/ps-park/availability?date=${date}&resourceId=${resourceId}`
      );
      const data = await res.json();

      if (!data.success || data.data.length === 0) {
        await ctx.editMessageText(
          "Нет данных о доступности. Попробуйте другую дату.",
          { reply_markup: backToPS() }
        );
        return;
      }

      const availability = data.data[0];
      const availableSlots = availability.slots.filter(
        (s: { isAvailable: boolean }) => s.isAvailable
      );

      if (availableSlots.length === 0) {
        await ctx.editMessageText(
          `На ${formatDate(date)} все слоты заняты.`,
          {
            reply_markup: new InlineKeyboard()
              .text("← Другая дата", `ps_select:${resourceId}`)
              .text("← Меню", "menu:main"),
          }
        );
        return;
      }

      const keyboard = new InlineKeyboard();
      for (const slot of availableSlots) {
        keyboard
          .text(
            `${slot.startTime} — ${slot.endTime}`,
            `ps_slot:${resourceId}:${date}:${slot.startTime}:${slot.endTime}`
          )
          .row();
      }
      keyboard.text("← Назад к датам", `ps_select:${resourceId}`);

      await ctx.editMessageText(
        // #534: resource.name — админский ввод (название стола).
        `🕐 <b>${escapeHtml(availability.resource.name)}</b>\n📅 ${formatDate(date)}\n\nВыберите время:`,
        { parse_mode: "HTML", reply_markup: keyboard }
      );
    } catch {
      await ctx.editMessageText("Ошибка загрузки. Попробуйте позже.", {
        reply_markup: backToPS(),
      });
    }
  });

  // Бронь Плей Парка — только со 100% предоплатой и акцептом оферты, а это умеет
  // страница на сайте. Из бота бронь не создаём, чтобы не открыть обход оплаты.
  // `ps_book` — кнопки «Подтвердить» в старых сообщениях.
  bot.callbackQuery(
    /^ps_(?:slot|book):[^:]+:(\d{4}-\d{2}-\d{2}):(\d{2}:\d{2}):(\d{2}:\d{2})$/,
    async (ctx) => {
      const [, date, startTime, endTime] = ctx.match;
      await ctx.answerCallbackQuery();

      await ctx.editMessageText(
        `🎮 <b>Плей Парк</b>\n\n` +
          `📅 ${formatDate(date)}\n` +
          `🕐 ${startTime} — ${endTime}\n\n` +
          `Бронь оформляется на сайте с онлайн-оплатой: выберите там это же время.`,
        {
          parse_mode: "HTML",
          reply_markup: new InlineKeyboard()
            .url("💳 Забронировать на сайте", ONLINE_BOOKING_URL)
            .row()
            .text("← Плей Парк", "pspark:list")
            .text("← Меню", "menu:main"),
        }
      );
    }
  );
}

async function loadPSList(ctx: BotContext) {
  if (ctx.callbackQuery) await ctx.answerCallbackQuery();
  await showPSList(ctx, true);
}

async function showPSList(ctx: BotContext, edit = false) {
  try {
    const res = await publicFetch("/api/ps-park");
    const data = await res.json();

    if (!data.success || data.data.length === 0) {
      const text = "Столы PlayStation не найдены. Попробуйте позже.";
      const opts = { reply_markup: new InlineKeyboard().text("← Меню", "menu:main") };
      if (edit) await ctx.editMessageText(text, opts);
      else await ctx.reply(text, opts);
      return;
    }

    const keyboard = new InlineKeyboard();
    keyboard.url("💳 Бронирование с онлайн-оплатой", ONLINE_BOOKING_URL).row();
    for (const resource of data.data) {
      const price = resource.pricePerHour ? `${Number(resource.pricePerHour)}₽/ч` : "";
      const capacity = resource.capacity ? `${resource.capacity} чел` : "";
      const info = [capacity, price].filter(Boolean).join(" · ");
      const label = info ? `${resource.name} (${info})` : resource.name;
      keyboard.text(label, `ps_select:${resource.id}`).row();
    }
    keyboard.text("← Главное меню", "menu:main");

    const text = "🎮 <b>Плей Парк</b>\n\nВыберите стол:";
    const opts = { parse_mode: "HTML" as const, reply_markup: keyboard };

    if (edit) await ctx.editMessageText(text, opts);
    else await ctx.reply(text, opts);
  } catch {
    const text = "Ошибка загрузки столов. Попробуйте позже.";
    if (edit) await ctx.editMessageText(text);
    else await ctx.reply(text);
  }
}

function backToPS() {
  return new InlineKeyboard()
    .text("← Плей Парк", "pspark:list")
    .text("← Меню", "menu:main");
}
