const API_URL = process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000";
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN || "";

/**
 * grammY обрабатывает апдейты по одному: без таймаута один зависший запрос к
 * сайту останавливает бота для всех пользователей.
 */
export const API_TIMEOUT_MS = 15_000;

/**
 * Make an authenticated request to the bot API.
 */
export async function botFetch(path: string, options?: RequestInit): Promise<Response> {
  const headers = new Headers(options?.headers);
  headers.set("Content-Type", "application/json");
  headers.set("x-bot-token", BOT_TOKEN);

  return fetch(`${API_URL}${path}`, {
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
    ...options,
    headers,
  });
}

/** Публичный GET (каталог, доступность) с тем же таймаутом. */
export async function publicFetch(path: string): Promise<Response> {
  return fetch(`${API_URL}${path}`, { signal: AbortSignal.timeout(API_TIMEOUT_MS) });
}

export { API_URL };
