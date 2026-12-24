import { telegramApi } from "@/lib/telegram/client";
import type { ChannelAdapter, UserWithContacts } from "../types";

/**
 * Telegram channel adapter.
 * Sends messages via Telegram Bot HTTP API.
 * Supports per-module bot tokens for admin notifications.
 */
export const telegramAdapter: ChannelAdapter = {
  channel: "TELEGRAM",

  async send(recipient, message, options) {
    const token = options?.botToken || process.env.TELEGRAM_BOT_TOKEN;
    if (!token) {
      return { success: false, error: "Telegram bot token not configured", notDelivered: true };
    }

    const send = () =>
      telegramApi(
        "sendMessage",
        { chat_id: recipient, text: message, parse_mode: "HTML" },
        { botToken: token }
      );
    let res = await send();
    // Соединение не открылось — сообщение не ушло, повтор безопасен.
    if (!res.ok && res.notSubmitted) res = await send();

    if (!res.ok) {
      const error = res.transportError
        ? res.description
        : `Telegram API: ${res.status ?? ""} ${res.description}`.replace("  ", " ");
      // 5xx мог вернуть релей уже после отправки, поэтому «точно не доставлено» —
      // только отказ самого Telegram (4xx) или неоткрытое соединение.
      const refused = !res.transportError && res.status !== undefined && res.status < 500;
      return { success: false, error, ...((refused || res.notSubmitted) && { notDelivered: true }) };
    }

    return { success: true };
  },

  resolveRecipient(user: UserWithContacts) {
    return user.telegramId || null;
  },
};
