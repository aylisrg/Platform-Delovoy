import crypto from "crypto";

/** Срок жизни ссылки; cookie браузера живёт столько же. */
export const MAGIC_LINK_TTL_SECONDS = 15 * 60;

/** httpOnly-cookie браузера, в котором ввели пароль вместе с запросом ссылки. */
export const MAGIC_LINK_BROWSER_COOKIE = "magic_link_browser";

export function generateBrowserNonce(): string {
  return crypto.randomBytes(32).toString("hex");
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

/** Запись Redis: хэш пароля вместе с отпечатком браузера, где его ввели. */
export function bindPasswordHash(passwordHash: string, browserNonce: string): string {
  return JSON.stringify({ passwordHash, browser: sha256(browserNonce) });
}

/**
 * Пароль из запроса ссылки, если её открыли в том же браузере.
 *
 * Запросить ссылку на чужой email и приложить к ней СВОЙ пароль может кто
 * угодно. Клик владельца ящика подтверждает адрес, но не этот пароль: без
 * сверки браузера аккаунт создавался с паролем постороннего.
 */
export function readBoundPasswordHash(
  raw: string | null,
  browserNonce: string | null | undefined
): string | null {
  if (!raw || !browserNonce) return null;
  try {
    const value = JSON.parse(raw) as { passwordHash?: unknown; browser?: unknown };
    if (typeof value.passwordHash !== "string" || typeof value.browser !== "string") return null;
    const expected = Buffer.from(value.browser, "hex");
    const actual = Buffer.from(sha256(browserNonce), "hex");
    if (expected.length !== actual.length) return null;
    return crypto.timingSafeEqual(expected, actual) ? value.passwordHash : null;
  } catch {
    return null; // запись прошлого релиза (голый хэш) — без пароля безопаснее
  }
}
