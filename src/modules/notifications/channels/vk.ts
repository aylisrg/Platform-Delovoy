import type { ChannelAdapter, UserWithContacts } from "../types";

/**
 * VK (Max) messenger channel adapter — отправка не реализована.
 *
 * Не зарегистрирован в `channels/index.ts`: пока канала нет, пользователь
 * только с VK честно получает SKIPPED «нет контакта», а не «отправлено».
 *
 * When implemented, will use VK API messages.send with community token:
 * POST https://api.vk.com/method/messages.send
 */
export const vkAdapter: ChannelAdapter = {
  channel: "VK",

  async send() {
    // TODO: integrate with VK Community Bot API
    return { success: false, error: "VK channel is not implemented", notDelivered: true };
  },

  resolveRecipient(user: UserWithContacts) {
    return user.vkId || null;
  },
};
