import type { NextAuthConfig } from "next-auth";
import type { Role } from "@prisma/client";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: Role;
      email?: string | null;
      name?: string | null;
      image?: string | null;
      adminSections: string[];
    };
  }

  interface User {
    role: Role;
  }
}

declare module "@auth/core/jwt" {
  interface JWT {
    id: string;
    role: Role;
    adminSections: string[];
    /** User.sessionVersion at issue time (ADR 2026-10-25 §Q1); absent on old tokens = 0. */
    sv?: number;
    /** Отпечаток пароля (`passwordTag`) — сессии закрываются при его сбросе. */
    pwd?: string;
  }
}

/**
 * Extract admin section slug from pathname.
 * "/admin/cafe" -> "cafe", "/admin/architect/logs" -> "architect"
 */
function getAdminSection(pathname: string): string | null {
  const match = pathname.match(/^\/admin\/([^/]+)/);
  return match ? match[1] : null;
}

// #527: literal first-segment route names under /api/gazebos/<x> и
// /api/ps-park/<x> — нужны, чтобы отличить настоящий resource id (публичный
// GET /api/gazebos/[id]) от литерального имени соседнего route.ts файла
// (bookings, timeline и т.п. — админские, с PII, публичными быть не должны).
export const GAZEBOS_RESERVED_SEGMENTS: ReadonlySet<string> = new Set([
  "book",
  "admin-book",
  "bookings",
  "analytics",
  "availability",
  "guests",
  "health",
  "marketing",
  "print-schedule",
  "settings",
  "timeline",
  "week-timeline",
]);
export const PS_PARK_RESERVED_SEGMENTS: ReadonlySet<string> = new Set([
  "book",
  "bookings",
  "admin-book",
  "active-sessions",
  "analytics",
  "auto-complete",
  "availability",
  "guests",
  "health",
  "print-schedule",
  "session-ending-alert",
  "sessions",
  "settings",
  "shift",
  "timeline",
  "week-timeline",
]);

/** GET /api/gazebos/<id> — публичная карточка ресурса (не литеральный route). */
function isGazeboResourceRoute(pathname: string): boolean {
  const match = pathname.match(/^\/api\/gazebos\/([^/]+)$/);
  return !!match && !GAZEBOS_RESERVED_SEGMENTS.has(match[1]);
}

/** GET /api/ps-park/<id> — публичная карточка стола (не литеральный route). */
function isPsParkResourceRoute(pathname: string): boolean {
  const match = pathname.match(/^\/api\/ps-park\/([^/]+)$/);
  return !!match && !PS_PARK_RESERVED_SEGMENTS.has(match[1]);
}

/** Разделы, из которых сотрудник открывает карточку гостя `/admin/clients/<id>`. */
const GUEST_CARD_SECTIONS = ["ps-park", "gazebos"];

// Edge-compatible auth config — no DB/Prisma imports.
// Used by middleware only. Full config (with PrismaAdapter) is in auth.ts.
export const authConfig: NextAuthConfig = {
  session: { strategy: "jwt" },
  pages: {
    signIn: "/auth/signin",
    newUser: "/auth/redirect",
    verifyRequest: "/auth/redirect",
    // Без своей страницы Auth.js рисует встроенную /api/auth/error, а она на
    // error=Configuration отвечает 500. Туда попадает любой мусорный запрос
    // сканера (GET /api/auth/signin/<провайдер>), и watchdog шлёт «всплеск 5xx».
    error: "/auth/signin",
  },
  providers: [],
  callbacks: {
    async jwt({ token, user, trigger }) {
      if (user) {
        token.id = user.id!;
        token.role = user.role ?? "USER";
        token.adminSections = [];
        // adminSections will be populated by full auth.ts config with DB access
      }
      if (trigger === "update" && token.id) {
        // Will be resolved by full auth.ts config with DB access
      }
      return token;
    },
    async session({ session, token }) {
      if (token) {
        session.user.id = token.id as string;
        session.user.role = (token.role as Role) ?? "USER";
        session.user.adminSections = (token.adminSections as string[]) ?? [];
      }
      return session;
    },
    async authorized({ auth, request }) {
      const { pathname } = request.nextUrl;

      const isAdminRoute = pathname.startsWith("/admin");
      const isApiRoute = pathname.startsWith("/api");
      const isAuthRoute = pathname.startsWith("/api/auth") || pathname.startsWith("/auth");
      const isHealthRoute = pathname.startsWith("/api/health");
      // #527: раньше здесь были широкие startsWith("/api/gazebos") и т.п. —
      // это открывало АНОНИМНЫЙ GET-доступ ко всем роутам под этими
      // префиксами, включая админские с PII (booking history, timeline,
      // active-sessions, /api/rental/[id] с полной карточкой арендатора).
      // Задумано было только для нескольких настоящих публичных виджетов
      // (доступность слотов, список ресурсов, меню, статичная инфо-страница
      // парковки) — теперь это точный allowlist, а не префикс. Аудит и
      // разбор по каждому роуту — issue #527.
      const isPublicApiRoute =
        pathname === "/api/cafe" ||
        pathname === "/api/cafe/health" ||
        pathname.startsWith("/api/cafe/menu/images/") ||
        pathname === "/api/gazebos" ||
        pathname === "/api/gazebos/availability" ||
        pathname === "/api/gazebos/health" ||
        isGazeboResourceRoute(pathname) ||
        pathname === "/api/ps-park" ||
        pathname === "/api/ps-park/availability" ||
        pathname === "/api/ps-park/health" ||
        isPsParkResourceRoute(pathname) ||
        pathname === "/api/parking" ||
        pathname === "/api/parking/health" ||
        pathname === "/api/rental/health" ||
        pathname === "/api/inventory" ||
        pathname === "/api/inventory/health" ||
        // Phase 5.4 public tasks endpoints (Wave 2 hotfix):
        //   /api/tasks/track/<publicId> — anonymous status tracking after /report
        //   /api/tasks/offices?q=...    — autosuggest used by the public /report form
        // Both are rate-limited by IP in the route handler itself.
        pathname.startsWith("/api/tasks/track") ||
        pathname === "/api/tasks/offices" ||
        // Страница ожидания оплаты поллит /api/payments/{id} анонимно (гостевые
        // чекауты кафе/беседок): cuid платежа — capability-токен, суммы и
        // контакты роут не отдаёт. Trailing slash обязателен: админский список
        // GET /api/payments остаётся за сессией.
        pathname.startsWith("/api/payments/") ||
        // Reconciliation-cron ходит из crontab без сессии; роут сам проверяет
        // CRON_SECRET (timingSafeEqual) и отвечает 401 без него.
        pathname === "/api/cron/payments-reconcile" ||
        // #917: crontab VPS (deploy.yml) дёргает эти два роута без сессии.
        // Без них в allowlist middleware отвечал 401 до хендлера, очередь
        // OutgoingNotification не разбиралась, а health видел lastRunAt=null.
        // Оба роута fail-secure: 503 без CRON_SECRET, 401 при неверном токене.
        pathname === "/api/cron/process-outgoing" ||
        pathname === "/api/cron/notifications" ||
        // «Мои брони» в боте: сервер бота ходит без сессии, роут сам сверяет
        // x-bot-token. Точный путь, а не префикс /api/bot/: остальные роуты
        // бота — POST и перечислены ниже.
        pathname === "/api/bot/my-bookings" ||
        // Действующая редакция оферты — метаданные (номер, slug, дата) для
        // формы бронирования. Публично по определению: сам текст лежит на
        // /oferta и открыт всем.
        pathname === "/api/legal/current" ||
        // Управление бронью по ссылке из письма: страница работает без
        // регистрации (ТЗ §8), капабилити-токен сверяется по SHA-256 в самом
        // роуте, чужой и несуществующий неразличимы. Trailing slash обязателен —
        // голого /api/booking не существует, а префикс без него открыл бы
        // будущие роуты под этим именем.
        pathname.startsWith("/api/booking/");
      const isPublicPostRoute =
        pathname === "/api/rental/inquiries" ||
        pathname.startsWith("/api/bot/") ||
        // Guest checkout: booking endpoints accept unauthenticated POSTs when
        // the body carries guestName + guestPhone. The handler enforces the rule.
        pathname === "/api/gazebos/book" ||
        pathname === "/api/ps-park/book" ||
        // QR-чекаут кафе: гостевой POST, IP rate-limit внутри роута.
        pathname === "/api/cafe/checkout" ||
        // Вебхук ЮKassa: шлётся серверами провайдера без сессии; роут
        // fail-secure — timingSafeEqual по секрету в URL, 503 без env-секрета.
        pathname.startsWith("/api/payments/yookassa/webhook/") ||
        // Вебхук Novofon: шлётся серверами Novofon без сессии; роут fail-secure —
        // сверяет ?token= / X-Webhook-Token или HMAC, 503 без env-секрета.
        pathname === "/api/telephony/webhook" ||
        // Вебхуки Avito (ADR 2026-04-28 §2.6-2.7): шлются серверами Avito без
        // сессии; оба роута сверяют ?token= с AvitoIntegration.webhookSecret.
        pathname === "/api/avito/webhook/messenger" ||
        pathname === "/api/avito/webhook/calls" ||
        // Автовход бот → сайт: сервер бота без сессии; роут fail-secure —
        // Bearer BOT_INTERNAL_SECRET (timingSafeEqual), 503 без секрета.
        pathname === "/api/internal/auth/bot-login-token" ||
        // Маяк клиентских ошибок: ошибки случаются и у анонимов, это
        // единственный замер из мобильных сетей РФ. IP rate-limit и Zod — в роуте.
        pathname === "/api/monitoring/client-error" ||
        // Public report form (Phase 5.4) — anonymous submission, IP rate-limited
        // (5/hour per IP) inside the route handler.
        pathname === "/api/tasks/report" ||
        // Отмена, перенос и оплата брони со страницы управления: тот же
        // капабилити-токен в пути, что и у GET (см. isPublicApiRoute).
        pathname.startsWith("/api/booking/") ||
        // Публичный ingest промежуточных шагов воронки (US-1 эпика #583, ADR
        // 2026-09-16): анонимные посетители, sendBeacon. Только клиентские
        // шаги — сервер сам проверяет это в схеме (продать конверсию нельзя).
        pathname === "/api/analytics/events";
      // CI-triggered endpoints with their own secret-based auth
      const isCiWebhook = pathname === "/api/admin/release-notify";
      // Webapp (Mini App) routes use their own JWT — not NextAuth sessions
      const isWebappRoute = pathname.startsWith("/api/webapp/");
      // Bot-internal endpoints use x-bot-token header auth
      const isBotInternalRoute = pathname.startsWith("/api/webapp/link/deep-link");

      if (isAuthRoute || isHealthRoute) return true;
      if (isPublicApiRoute && request.method === "GET") return true;
      if (isPublicPostRoute && request.method === "POST") return true;
      if (isCiWebhook && request.method === "POST") return true;
      // Webapp and bot-internal routes handle their own auth (JWT / x-bot-token)
      if (isWebappRoute || isBotInternalRoute) return true;

      if (isAdminRoute) {
        // #591: next-auth@5.0.0-beta.31's handleAuth() only enforces this
        // callback's decision when it returns a Response — a bare boolean
        // is silently discarded whenever a custom middleware function is
        // passed to auth() (which src/proxy.ts always does, for staging
        // guards). `return false` here used to let every unauthenticated
        // request straight through to the page. Always return a Response
        // for deny paths under /admin/*.
        if (!auth?.user) {
          const signInUrl = request.nextUrl.clone();
          signInUrl.pathname = "/auth/signin";
          signInUrl.searchParams.set("callbackUrl", request.nextUrl.href);
          return Response.redirect(signInUrl);
        }
        const role = auth.user.role;

        // /admin/forbidden is accessible to any authenticated user (error page)
        if (pathname === "/admin/forbidden") return true;

        // SUPERADMIN always has full access
        if (role === "SUPERADMIN") return true;

        // ADMIN and MANAGER need to be checked against their assigned admin sections
        if (role === "ADMIN" || role === "MANAGER") {
          const section = getAdminSection(pathname);
          if (!section) return true; // /admin root — redirect will handle

          const adminSections: string[] = auth.user.adminSections ?? [];
          // Карточка гостя (не список) открывается и из раздела модуля. Чей это
          // гость, здесь не узнать — без БД; решает canViewClient на странице и в API.
          const opensGuestCard =
            /^\/admin\/clients\/[^/]+$/.test(pathname) &&
            GUEST_CARD_SECTIONS.some((slug) => adminSections.includes(slug));
          if (!adminSections.includes(section) && !opensGuestCard) {
            return Response.redirect(
              new URL("/admin/forbidden", request.nextUrl.origin)
            );
          }
          return true;
        }

        // #591: same as above — must be a Response, not a bare boolean.
        return Response.redirect(
          new URL("/admin/forbidden", request.nextUrl.origin)
        ); // USER role — no admin access
      }

      // Admin API routes — check section permissions
      if (isApiRoute && pathname.startsWith("/api/admin")) {
        if (!auth?.user) {
          return Response.json(
            { success: false, error: { code: "UNAUTHORIZED", message: "Необходимо войти в аккаунт" } },
            { status: 401 }
          );
        }
        const role = auth.user.role;
        if (role !== "SUPERADMIN" && role !== "ADMIN" && role !== "MANAGER") {
          return Response.json(
            { success: false, error: { code: "FORBIDDEN", message: "Доступ запрещён" } },
            { status: 403 }
          );
        }
        return true;
      }

      if (isApiRoute) {
        if (!auth?.user) {
          return Response.json(
            { success: false, error: { code: "UNAUTHORIZED", message: "Необходимо войти в аккаунт" } },
            { status: 401 }
          );
        }
        return true;
      }

      return true;
    },
  },
  events: {
    async createUser({ user }) {
      console.log(`[Auth] New user created: ${user.email || user.id}`);
    },
  },
};
