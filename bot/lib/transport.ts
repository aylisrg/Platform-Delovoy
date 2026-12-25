import { Agent } from "node:https";
import type { ApiClientOptions, Transformer } from "grammy";
import { HttpsProxyAgent } from "https-proxy-agent";
import {
  DEFAULT_TELEGRAM_API_ROOT,
  getTelegramApiRoot,
  getTelegramProxyUrl,
  telegramApi,
} from "../../src/lib/telegram/client";

/**
 * Transport for grammY with the same failover as `telegramApi()`.
 *
 * grammY retries a dead relay forever and logs nothing, so with a stale
 * TELEGRAM_PROXY_URL the bot stayed silent while the heartbeat (which goes
 * through `telegramApi` and falls back to the direct path) kept it «healthy».
 *
 * The route is chosen by a getMe probe BEFORE the call, never by repeating a
 * failed one: a repeated sendMessage could reach the user twice.
 */
export const PROBE_TIMEOUT_MS = 5_000;
export const RECHECK_INTERVAL_MS = 10 * 60_000;
/** Above grammY's 30 s long poll; its default of 500 s hides a dead connection. */
export const REQUEST_TIMEOUT_SECONDS = 60;

type Route = "configured" | "direct";

export type BotTransport = {
  client: ApiClientOptions;
  /** Install with `bot.api.config.use()`; undefined when no relay is configured. */
  transformer?: Transformer;
};

export function createBotTransport(
  botToken: string,
  { directRoot = DEFAULT_TELEGRAM_API_ROOT, now = Date.now }: { directRoot?: string; now?: () => number } = {}
): BotTransport {
  const proxyUrl = getTelegramProxyUrl();
  const configuredRoot = getTelegramApiRoot();
  if (!proxyUrl && configuredRoot === DEFAULT_TELEGRAM_API_ROOT) {
    return { client: { apiRoot: directRoot, timeoutSeconds: REQUEST_TIMEOUT_SECONDS } };
  }

  const proxyAgent = proxyUrl ? new HttpsProxyAgent(proxyUrl) : undefined;
  const httpsAgent = new Agent({ keepAlive: true });

  let route: Route = "configured";
  let checkedAt: number | null = null;
  let probing: Promise<void> | null = null;

  const probe = () =>
    (probing ??= telegramApi("getMe", undefined, { botToken, route: "configured", timeoutMs: PROBE_TIMEOUT_MS })
      .then((res) => {
        const next: Route = res.ok ? "configured" : "direct";
        if (next !== route) {
          console.warn(
            res.ok
              ? "[Bot] релей Telegram снова отвечает — возвращаюсь на него"
              : `[Bot] релей Telegram недоступен (${res.description}) — работаю напрямую через api.telegram.org`
          );
        }
        route = next;
        checkedAt = now();
      })
      .finally(() => {
        probing = null;
      }));

  const transformer: Transformer = async (prev, method, payload, signal) => {
    if (checkedAt === null) await probe();
    // A known route keeps serving while it is re-checked in the background.
    else if (now() - checkedAt >= RECHECK_INTERVAL_MS) void probe();
    try {
      return await prev(method, payload, signal);
    } catch (err) {
      // Transport failure (API errors are returned, not thrown): probe again next time.
      checkedAt = null;
      throw err;
    }
  };

  return {
    client: {
      apiRoot: configuredRoot,
      timeoutSeconds: REQUEST_TIMEOUT_SECONDS,
      buildUrl: (_root, token, method) =>
        `${route === "configured" ? configuredRoot : directRoot}/bot${token}/${method}`,
      baseFetchConfig: {
        compress: true,
        agent: (url: URL) => {
          if (route === "configured" && proxyAgent) return proxyAgent;
          return url.protocol === "https:" ? httpsAgent : undefined;
        },
      },
    },
    transformer,
  };
}
