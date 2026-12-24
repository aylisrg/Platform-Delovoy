import type { NextConfig } from "next";

// Базовый CSP — разрешает только доверенные источники
const csp = (frameAncestors: string) =>
  [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://mc.yandex.ru https://mc.yandex.com https://yastatic.net https://telegram.org",
    "style-src 'self' 'unsafe-inline'",
    // #495: шрифты теперь self-hosted (next/font/local) — Google Fonts
    // больше не источник ни на сборке, ни в рантайме.
    "font-src 'self'",
    "img-src 'self' data: blob: https://mc.yandex.ru https://mc.yandex.com https://avatars.yandex.net https://lh3.googleusercontent.com https://t.me https://api.telegram.org https://avatars.githubusercontent.com",
    "media-src 'self'",
    "connect-src 'self' https://mc.yandex.ru https://mc.yandex.com https://api.telegram.org https://oauth.telegram.org wss://*.delovoy-park.ru",
    "frame-src https://oauth.telegram.org https://yandex.ru https://*.yandex.ru https://*.yandex.net",
    `frame-ancestors ${frameAncestors}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-XSS-Protection", value: "1; mode=block" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
];

const nextConfig: NextConfig = {
  output: "standalone",
  poweredByHeader: false,
  turbopack: {
    root: process.cwd(),
  },
  experimental: {
    // forbidden() (next/navigation) throws "is experimental and only
    // allowed to be enabled when experimental.authInterrupts is enabled"
    // without this — used across admin/{cafe,rental,nedelovoy}/**.
    authInterrupts: true,
  },
  images: {
    // Фото в /media не меняются под тем же именем, а пережатие грузит CPU VPS:
    // держим готовый вариант столько же, сколько браузер держит оригинал.
    minimumCacheTTL: 2592000,
    // External avatar/photo sources we render via next/image. Mirrors the
    // img-src directive in CSP above — keep them in sync.
    remotePatterns: [
      { protocol: "https", hostname: "avatars.yandex.net" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      { protocol: "https", hostname: "t.me" },
      { protocol: "https", hostname: "api.telegram.org" },
      { protocol: "https", hostname: "avatars.githubusercontent.com" },
    ],
  },
  async headers() {
    return [
      {
        // Security headers on all routes
        source: "/:path*",
        headers: [...securityHeaders, { key: "Content-Security-Policy", value: csp("'self'") }],
      },
      {
        source: "/((?!webapp(?:/|$)).*)",
        headers: [{ key: "X-Frame-Options", value: "SAMEORIGIN" }],
      },
      {
        // Telegram Web открывает Mini App в iframe, а X-Frame-Options не умеет
        // разрешить конкретный сайт — поэтому здесь только frame-ancestors.
        // nginx повторяет исключение через $delovoy_frame_options.
        source: "/webapp/:path*",
        headers: [{ key: "Content-Security-Policy", value: csp("'self' https://web.telegram.org https://*.telegram.org") }],
      },
      {
        // Служебные и личные страницы — не для поиска. Заголовком, а не через
        // robots.txt: закрытую там страницу робот не читает и запрета не видит.
        source: "/(webapp|payments|track|report|auth|booking|r)/:path*",
        headers: [{ key: "X-Robots-Tag", value: "noindex" }],
      },
      {
        // Tracking redirect (ADR 2026-10-25 §Q4): the landing page must not
        // see /r/<code> in document.referrer — on-page analytics would collect
        // it. For the same key the later rule wins, so this overrides the
        // global policy above (nginx mirrors it via $delovoy_referrer_policy).
        source: "/r/:code*",
        headers: [{ key: "Referrer-Policy", value: "no-referrer" }],
      },
      {
        // Private / always-fresh routes: never cache (auth state, personal
        // data, live booking availability). Public marketing pages are NOT
        // matched here so their ISR cache headers (s-maxage / SWR) survive —
        // a blanket no-store previously defeated all caching and CDN offload.
        source:
          // Фото меню — исключение: роут сам отдаёт им долгий кэш, а no-store
          // отправлял каждый показ в БД и на диск.
          "/((?!api/cafe/menu/images/)(?:admin|dashboard|webapp|api|auth|track|ps-park|gazebos|report).*)",
        headers: [
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Pragma",
            value: "no-cache",
          },
        ],
      },
      {
        // Static assets (JS/CSS with hashes): immutable
        source: "/_next/static/(.*)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Media files: cache 30 days
        source: "/media/(.*)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, stale-while-revalidate=86400",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
