import { Bot, InlineKeyboard } from "grammy";
import type { Context } from "grammy";

import { botFetch } from "../lib/api";
import { escapeHtml } from "@/lib/telegram/escape";

type BotContext = Context;

const STATUS_LABELS: Record<string, string> = {
  PENDING: "⏳ Ожидает",
  CONFIRMED: "✅ Подтверждено",
  // Заехавшая бронь теперь приходит в списке (#424) — без подписи пользователь
  // увидел бы сырое "CHECKED_IN". Кнопки отмены у неё нет: фильтр cancellable
  // ниже пропускает только PENDING и CONFIRMED, и это правильно — гость уже на месте.
  CHECKED_IN: "🎮 Идёт сейчас",
  CANCELLED: "❌ Отменено",
  COMPLETED: "✔️ Завершено",
};

const MODULE_LABELS: Record<string, string> = {
  gazebos: "🏕 Барбекю Парк",
  "ps-park": "🎮 Плей Парк",
};

/**
 * Register "My Bookings" handler — shows user's active bookings by telegramId.
 */
export function registerMyBookingsHandler(bot: Bot<BotContext>) {
  bot.callbackQuery("menu:my-bookings", loadBookings);
  bot.callbackQuery("mybookings:list", loadBookings);

  bot.command("mybookings", async (ctx) => {
    await showBookings(ctx);
  });

  // Cancel a booking
  bot.callbackQuery(/^mybookings_cancel:(.+)$/, async (ctx) => {
    const bookingId = ctx.match[1];
    await ctx.answerCallbackQuery();

    await ctx.editMessageText(
      "Вы уверены, что хотите отменить это бронирование?",
      {
        reply_markup: new InlineKeyboard()
          .text("✅ Да, отменить", `mybookings_do_cancel:${bookingId}`)
          .text("❌ Нет", "mybookings:list"),
      }
    );
  });

  // Confirm cancellation
  bot.callbackQuery(/^mybookings_do_cancel:(.+)$/, async (ctx) => {
    const bookingId = ctx.match[1];
    await ctx.answerCallbackQuery("Отменяем...");
    await performCancel(ctx, bookingId, false);
  });

  // #427: поздняя отмена требует подтверждения штрафа — отдельная кнопка вместо
  // тихого "✅ отменено" на брони, которая на самом деле осталась активной.
  bot.callbackQuery(/^mybookings_confirm_penalty:(.+)$/, async (ctx) => {
    const bookingId = ctx.match[1];
    await ctx.answerCallbackQuery("Отменяем со штрафом...");
    await performCancel(ctx, bookingId, true);
  });
}

/**
 * Отменяет бронь через /api/bot/cancel-booking. На PENALTY_CONFIRMATION_REQUIRED
 * (#427) не показывает ложный успех — предлагает подтвердить штраф отдельной
 * кнопкой, которая повторяет запрос с confirmPenalty: true.
 */
export async function performCancel(ctx: BotContext, bookingId: string, confirmPenalty: boolean) {
  const telegramId = ctx.from?.id?.toString();
  if (!telegramId) {
    await ctx.editMessageText("Ошибка авторизации.");
    return;
  }

  try {
    const res = await botFetch("/api/bot/cancel-booking", {
      method: "POST",
      body: JSON.stringify({ telegramId, bookingId, confirmPenalty }),
    });

    const data = await res.json();

    if (data.success) {
      await ctx.editMessageText(
        "✅ Бронирование отменено.",
        {
          reply_markup: new InlineKeyboard()
            .text("📋 Мои брони", "mybookings:list")
            .text("← Меню", "menu:main"),
        }
      );
      return;
    }

    if (data.error?.code === "PENALTY_CONFIRMATION_REQUIRED") {
      const penaltyAmount = data.error?.metadata?.penaltyAmount;
      const amountText =
        typeof penaltyAmount === "number"
          ? `${penaltyAmount.toLocaleString("ru-RU")} ₽`
          : "штраф";
      await ctx.editMessageText(
        `⚠️ Отмена позже допустимого срока — удерживается ${amountText}.\n\nВсё равно отменить?`,
        {
          reply_markup: new InlineKeyboard()
            .text("✅ Да, отменить со штрафом", `mybookings_confirm_penalty:${bookingId}`)
            .text("❌ Нет", "mybookings:list"),
        }
      );
      return;
    }

    await ctx.editMessageText(
      `❌ ${data.error?.message || "Не удалось отменить."}`,
      {
        reply_markup: new InlineKeyboard()
          .text("📋 Назад", "mybookings:list")
          .text("← Меню", "menu:main"),
      }
    );
  } catch {
    await ctx.editMessageText("Ошибка сети. Попробуйте позже.", {
      reply_markup: new InlineKeyboard().text("← Меню", "menu:main"),
    });
  }
}

async function loadBookings(ctx: BotContext) {
  if (ctx.callbackQuery) await ctx.answerCallbackQuery();
  await showBookings(ctx, true);
}

export async function showBookings(ctx: BotContext, edit = false) {
  const telegramId = ctx.from?.id?.toString();
  if (!telegramId) {
    const text = "Не удалось определить пользователя.";
    if (edit) await ctx.editMessageText(text);
    else await ctx.reply(text);
    return;
  }

  try {
    const res = await botFetch(
      `/api/bot/my-bookings?telegramId=${telegramId}`
    );
    const data = await res.json();
    // Отказ API — не «броней нет»: иначе гость решит, что его бронь пропала.
    if (!data.success) throw new Error(data.error?.code ?? "MY_BOOKINGS_FAILED");

    if (data.data.length === 0) {
      const text = "📋 У вас пока нет бронирований.\n\nЗабронируйте беседку или стол в Плей Парке!";
      const keyboard = new InlineKeyboard()
        .text("🏕 Барбекю Парк", "gazebos:list")
        .text("🎮 Плей Парк", "pspark:list")
        .row()
        .text("← Главное меню", "menu:main");

      if (edit) await ctx.editMessageText(text, { reply_markup: keyboard });
      else await ctx.reply(text, { reply_markup: keyboard });
      return;
    }

    const bookings = data.data as Array<{
      id: string;
      moduleSlug: string;
      resourceName: string;
      date: string;
      startTime: string;
      endTime: string;
      status: string;
    }>;

    // #534: resourceName — админский ввод (название беседки/стола).
    const lines = bookings.map((b) => {
      const moduleLabel = MODULE_LABELS[b.moduleSlug] || b.moduleSlug;
      const status = STATUS_LABELS[b.status] || b.status;
      const date = new Date(b.date).toLocaleDateString("ru-RU", {
        day: "numeric",
        month: "short",
      });
      return `${moduleLabel} · ${escapeHtml(b.resourceName)}\n   📅 ${date} · 🕐 ${b.startTime}–${b.endTime}\n   ${status}`;
    });

    const text = `📋 <b>Ваши бронирования</b>\n\n${lines.join("\n\n")}`;

    // Add cancel buttons for PENDING/CONFIRMED bookings
    const keyboard = new InlineKeyboard();
    const cancellable = bookings.filter(
      (b) => b.status === "PENDING" || b.status === "CONFIRMED"
    );
    for (const b of cancellable) {
      const label = `❌ Отменить: ${b.resourceName}`;
      keyboard.text(label, `mybookings_cancel:${b.id}`).row();
    }
    keyboard.text("🔄 Обновить", "mybookings:list").row();
    keyboard.text("← Главное меню", "menu:main");

    if (edit) await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: keyboard });
    else await ctx.reply(text, { parse_mode: "HTML", reply_markup: keyboard });
  } catch (err) {
    // «Обновить» без изменений: Telegram отвечает 400, список уже верный.
    if (err instanceof Error && err.message.includes("message is not modified")) return;

    const text = "Ошибка загрузки бронирований. Попробуйте позже.";
    const opts = {
      reply_markup: new InlineKeyboard()
        .text("🔄 Повторить", "mybookings:list")
        .text("← Меню", "menu:main"),
    };
    if (edit) await ctx.editMessageText(text, opts);
    else await ctx.reply(text, opts);
  }
}
