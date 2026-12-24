import { Bot, InlineKeyboard } from "grammy";
import type { Context } from "grammy";

import { botFetch, publicFetch } from "../lib/api";
import { formatDayLong as formatDate, upcomingDates } from "../lib/dates";
import { escapeHtml } from "@/lib/telegram/escape";
import { parseMoscowDateTime } from "@/lib/format";

type BotContext = Context;

type Slot = { startTime: string; endTime: string; isAvailable: boolean };

/**
 * Варианты брони минимальной длительности. Слоты в API часовые, а бронь короче
 * `minHours` сервер отклоняет — предлагать отдельный час бессмысленно.
 */
export function bookingWindows(
  slots: Slot[],
  minHours: number,
  date: string,
  now: Date = new Date()
): Array<{ startTime: string; endTime: string }> {
  const windows: Array<{ startTime: string; endTime: string }> = [];
  for (let i = 0; i + minHours <= slots.length; i++) {
    const part = slots.slice(i, i + minHours);
    if (!part.every((s) => s.isAvailable)) continue;
    if (parseMoscowDateTime(date, part[0].startTime) <= now) continue;
    windows.push({ startTime: part[0].startTime, endTime: part[part.length - 1].endTime });
  }
  return windows;
}

/**
 * Register gazebo booking handlers on the bot instance.
 */
export function registerGazeboHandlers(bot: Bot<BotContext>) {
  // Menu entry point
  bot.callbackQuery("menu:gazebos", loadGazeboList);
  bot.callbackQuery("gazebos:list", loadGazeboList);

  // /gazebos command
  bot.command("gazebos", async (ctx) => {
    await showGazeboList(ctx);
  });

  // Select gazebo → show dates
  bot.callbackQuery(/^gz_select:(.+)$/, async (ctx) => {
    const resourceId = ctx.match[1];
    await ctx.answerCallbackQuery();

    const keyboard = new InlineKeyboard();
    for (const { value, label } of upcomingDates(7)) {
      keyboard.text(label, `gz_date:${resourceId}:${value}`).row();
    }
    keyboard.text("← Назад", "gazebos:list");

    await ctx.editMessageText("📅 Выберите дату:", {
      reply_markup: keyboard,
    });
  });

  // Select date → show time slots
  bot.callbackQuery(/^gz_date:(.+):(.+)$/, async (ctx) => {
    const resourceId = ctx.match[1];
    const date = ctx.match[2];
    await ctx.answerCallbackQuery();

    try {
      const res = await publicFetch(
        `/api/gazebos/availability?date=${date}&resourceId=${resourceId}`
      );
      const data = await res.json();
      const availability = data.success ? data.data.resources[0] : undefined;

      if (!availability) {
        await ctx.editMessageText(
          "Нет данных о доступности. Попробуйте другую дату.",
          { reply_markup: backToGazebos() }
        );
        return;
      }

      const minHours = Number(data.data.minBookingHours) || 1;
      const windows = bookingWindows(availability.slots, minHours, date);

      if (windows.length === 0) {
        await ctx.editMessageText(
          `На ${formatDate(date)} свободного времени нет.`,
          {
            reply_markup: new InlineKeyboard()
              .text("← Другая дата", `gz_select:${resourceId}`)
              .text("← Меню", "menu:main"),
          }
        );
        return;
      }

      const keyboard = new InlineKeyboard();
      for (const slot of windows) {
        keyboard
          .text(
            `${slot.startTime} — ${slot.endTime}`,
            `gz_slot:${resourceId}:${date}:${slot.startTime}:${slot.endTime}`
          )
          .row();
      }
      keyboard.text("← Назад к датам", `gz_select:${resourceId}`);

      await ctx.editMessageText(
        // #534: resource.name — админский ввод (название беседки).
        `🕐 <b>${escapeHtml(availability.resource.name)}</b>\n📅 ${formatDate(date)}\n\nВыберите время (минимум ${minHours} ч). Дольше — в приложении или на сайте:`,
        { parse_mode: "HTML", reply_markup: keyboard }
      );
    } catch {
      await ctx.editMessageText("Ошибка загрузки. Попробуйте позже.", {
        reply_markup: backToGazebos(),
      });
    }
  });

  // Confirm slot selection. Время само содержит двоеточие («10:00»), поэтому
  // части шаблона заданы точно: жадные группы резали слот не там.
  bot.callbackQuery(/^gz_slot:([^:]+):(\d{4}-\d{2}-\d{2}):(\d{2}:\d{2}):(\d{2}:\d{2})$/, async (ctx) => {
    const resourceId = ctx.match[1];
    const date = ctx.match[2];
    const startTime = ctx.match[3];
    const endTime = ctx.match[4];
    await ctx.answerCallbackQuery();

    await ctx.editMessageText(
      `📋 <b>Подтвердите бронирование</b>\n\n` +
        `📅 ${formatDate(date)}\n` +
        `🕐 ${startTime} — ${endTime}\n\n` +
        `Забронировать?`,
      {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text("✅ Подтвердить", `gz_book:${resourceId}:${date}:${startTime}:${endTime}`)
          .text("❌ Отмена", "gazebos:list"),
      }
    );
  });

  // Create booking via API
  bot.callbackQuery(/^gz_book:([^:]+):(\d{4}-\d{2}-\d{2}):(\d{2}:\d{2}):(\d{2}:\d{2})$/, async (ctx) => {
    const resourceId = ctx.match[1];
    const date = ctx.match[2];
    const startTime = ctx.match[3];
    const endTime = ctx.match[4];
    await ctx.answerCallbackQuery("Создаём бронирование...");

    const telegramId = ctx.from?.id?.toString();
    if (!telegramId) {
      await ctx.editMessageText("Ошибка: не удалось определить пользователя.", {
        reply_markup: backToGazebos(),
      });
      return;
    }

    try {
      const res = await botFetch("/api/bot/book", {
        method: "POST",
        body: JSON.stringify({
          telegramId,
          moduleSlug: "gazebos",
          resourceId,
          date,
          startTime,
          endTime,
          telegramUser: {
            id: ctx.from.id,
            first_name: ctx.from.first_name,
            last_name: ctx.from.last_name,
            username: ctx.from.username,
          },
        }),
      });

      const data = await res.json();

      if (data.success) {
        // Ссылку на оплату без акцепта не выдаём: условия и согласие — на
        // странице брони. Telegram отклоняет кнопки не с https (dev-окружение).
        const manageUrl: unknown = data.data?.manageUrl;
        const hasManagePage = typeof manageUrl === "string" && manageUrl.startsWith("https://");
        const keyboard = new InlineKeyboard();
        if (hasManagePage) keyboard.url("📄 Условия и управление бронью", manageUrl).row();
        keyboard.text("📋 Мои брони", "mybookings:list").text("← Меню", "menu:main");

        await ctx.editMessageText(
          `✅ <b>Бронирование создано!</b>\n\n` +
            `📅 ${formatDate(date)}\n` +
            `🕐 ${startTime} — ${endTime}\n\n` +
            `Статус: ожидает подтверждения.\n` +
            (hasManagePage
              ? `Условия, оплата и отмена — на странице брони по кнопке ниже.`
              : `Мы уведомим вас, когда менеджер подтвердит бронь.`),
          { parse_mode: "HTML", reply_markup: keyboard }
        );
      } else {
        const errorMsg = data.error?.message || "Не удалось создать бронирование";
        await ctx.editMessageText(
          `❌ ${errorMsg}`,
          { reply_markup: backToGazebos() }
        );
      }
    } catch {
      // Ответ мог потеряться уже после создания брони.
      await ctx.editMessageText("Ошибка сети. Проверьте «Мои брони», прежде чем пробовать снова.", {
        reply_markup: backToGazebos().row().text("📋 Мои брони", "mybookings:list"),
      });
    }
  });
}

async function loadGazeboList(ctx: BotContext) {
  if (ctx.callbackQuery) await ctx.answerCallbackQuery();
  await showGazeboList(ctx, true);
}

async function showGazeboList(ctx: BotContext, edit = false) {
  try {
    const res = await publicFetch("/api/gazebos");
    const data = await res.json();

    if (!data.success || data.data.length === 0) {
      const text = "Беседки не найдены. Попробуйте позже.";
      const opts = { reply_markup: new InlineKeyboard().text("← Меню", "menu:main") };
      if (edit) await ctx.editMessageText(text, opts);
      else await ctx.reply(text, opts);
      return;
    }

    const keyboard = new InlineKeyboard();
    for (const resource of data.data) {
      const price = resource.pricePerHour ? `${Number(resource.pricePerHour)}₽/ч` : "";
      const capacity = resource.capacity ? `${resource.capacity} чел` : "";
      const info = [capacity, price].filter(Boolean).join(" · ");
      const label = info ? `${resource.name} (${info})` : resource.name;
      keyboard.text(label, `gz_select:${resource.id}`).row();
    }
    keyboard.text("← Главное меню", "menu:main");

    const text = "🏕 <b>Барбекю Парк «Деловой»</b>\n\nВыберите беседку:";
    const opts = { parse_mode: "HTML" as const, reply_markup: keyboard };

    if (edit) await ctx.editMessageText(text, opts);
    else await ctx.reply(text, opts);
  } catch {
    const text = "Ошибка загрузки беседок. Попробуйте позже.";
    if (edit) await ctx.editMessageText(text);
    else await ctx.reply(text);
  }
}

function backToGazebos() {
  return new InlineKeyboard()
    .text("← Барбекю Парк", "gazebos:list")
    .text("← Меню", "menu:main");
}
