import { apiResponse, apiError } from "@/lib/api-response";
import { sendMagicLinkSchema } from "@/modules/auth/validation";
import { safeCallbackUrl } from "@/lib/safe-callback-url";
import { getClientIp } from "@/lib/client-ip";
import { retryAfterText, takeAttempt } from "@/lib/rate-limit";
import {
  canSendMagicLink,
  generateAndStoreMagicLink,
  sendMagicLinkEmail,
} from "@/modules/auth/email-magic-link.service";
import {
  MAGIC_LINK_BROWSER_COOKIE,
  MAGIC_LINK_TTL_SECONDS,
  generateBrowserNonce,
} from "@/modules/auth/magic-link-browser";

const SEND_WINDOW_SECONDS = 10 * 60;

/**
 * POST /api/auth/email/send
 *
 * Sends a magic link to the provided email. Always returns the same
 * { success: true, sent: true } payload regardless of whether the user
 * exists, to prevent account enumeration. Credentials (email + password)
 * login is handled separately by NextAuth's /api/auth/callback/credentials.
 */
export async function POST(request: Request) {
  // Чужая страница может отправить сюда форму из браузера жертвы, но не с
  // JSON-типом: тот требует CORS-разрешения. Иначе cookie ниже привязала бы
  // пароль, выбранный этой страницей, к браузеру самой жертвы.
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return apiError("INVALID_BODY", "Некорректный запрос", 400);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiError("INVALID_BODY", "Некорректный запрос", 400);
  }

  const parsed = sendMagicLinkSchema.safeParse(body);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message || "Ошибка валидации";
    return apiError("VALIDATION_ERROR", message, 422);
  }

  const { email, password, callbackUrl } = parsed.data;
  const normalized = email.toLowerCase().trim();

  // Адрес возврата приходит из query-строки страницы входа, то есть от того,
  // кто прислал ссылку. Нормализуем ЗДЕСЬ, до записи: в Redis должен лечь
  // только свой путь, иначе письмо превратилось бы в инструмент увода на
  // чужой домен. Чужое значение молча отбрасываем — вход всё равно сработает,
  // просто по роли.
  const appUrl =
    process.env.NEXTAUTH_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "http://localhost:3000";
  const safeTarget = safeCallbackUrl(callbackUrl, appUrl);

  const canSend = await canSendMagicLink(normalized);
  if (!canSend) {
    return apiError(
      "RATE_LIMIT",
      "Подождите минуту перед повторной отправкой",
      429
    );
  }

  // Минутной паузы мало: она не ограничивает ни число адресов с одного IP, ни
  // поток писем в один ящик. Окно короткое — посторонний не закроет вход
  // надолго; общий счётчик IP мягкий из-за CGNAT мобильных сетей.
  const ip = getClientIp(request);
  const attempt = await takeAttempt("magic-link", [
    { name: "ip-email", subject: `${ip}|${normalized}`, limit: 5, windowSeconds: SEND_WINDOW_SECONDS },
    { name: "ip", subject: ip, limit: 30, windowSeconds: SEND_WINDOW_SECONDS },
    { name: "email", subject: normalized, limit: 8, windowSeconds: SEND_WINDOW_SECONDS },
  ]);
  if (!attempt.allowed) {
    return apiError(
      "RATE_LIMIT",
      `Слишком много писем. Попробуйте ${retryAfterText(attempt.retryAfterSeconds)}`,
      429
    );
  }

  const browserNonce = password ? generateBrowserNonce() : undefined;

  try {
    const token = await generateAndStoreMagicLink(
      normalized,
      password,
      safeTarget,
      browserNonce
    );
    await sendMagicLinkEmail(normalized, token);
  } catch (err) {
    console.error("[Magic Link] Send failed:", err);
    return apiError(
      "SEND_FAILED",
      "Не удалось отправить письмо. Попробуйте позже.",
      500
    );
  }

  const response = apiResponse({ sent: true });
  if (browserNonce) {
    response.cookies.set(MAGIC_LINK_BROWSER_COOKIE, browserNonce, {
      httpOnly: true,
      // Не strict: из письма приходят переходом с другого сайта.
      sameSite: "lax",
      secure: appUrl.startsWith("https://"),
      path: "/api/auth/verify-email",
      maxAge: MAGIC_LINK_TTL_SECONDS,
    });
  }
  return response;
}
