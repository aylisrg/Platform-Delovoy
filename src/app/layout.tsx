import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import { SessionProvider } from "@/components/providers/session-provider";
import { StagingBanner } from "@/components/StagingBanner";
import { ClientErrorBeacon } from "@/components/ClientErrorBeacon";
import { ChunkReloadGuard } from "@/components/ChunkReloadGuard";
import { PARK_LOCATION } from "@/lib/park-location";
import { OG_IMAGE, SITE_NAME } from "@/lib/seo/site";
import "./globals.css";

const YM_ID = 73068007;

// #495: next/font/google скачивает шрифты во время `npm run build` — сбой
// доступа к Google Fonts валит прод-сборку целиком (падало 2026-08-12).
// Файлы лежат в репозитории; next/font/local даёт тот же self-hosting и preload.
// Каждый файл предзагружается на каждой странице, поэтому в них только
// латиница, кириллица, пунктуация и стрелки, а Inter — один вариативный файл
// вместо четырёх. Нужен новый символ — его надо добавить в файл шрифта.
const manrope = localFont({
  src: [
    { path: "./fonts/manrope-400.woff2", weight: "400", style: "normal" },
    { path: "./fonts/manrope-500.woff2", weight: "500", style: "normal" },
    { path: "./fonts/manrope-600.woff2", weight: "600", style: "normal" },
    { path: "./fonts/manrope-700.woff2", weight: "700", style: "normal" },
  ],
  variable: "--font-manrope",
  display: "swap",
});

const inter = localFont({
  src: "./fonts/inter-variable.woff2",
  weight: "400 700",
  variable: "--font-inter",
  display: "swap",
});

const APP_URL = process.env.NEXT_PUBLIC_APP_URL || "https://delovoy-park.ru";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#09090b" },
  ],
};

export const metadata: Metadata = {
  metadataBase: new URL(APP_URL),
  title: {
    default: "Деловой Парк — бизнес-парк в Селятино",
    template: "%s | Деловой Парк",
  },
  description:
    "Бизнес-парк «Деловой» в Селятино, 30 км от Москвы по Киевскому шоссе: офисы, беседки с мангалом, PlayStation 5 по часам, кафе и охраняемая стоянка.",
  authors: [{ name: SITE_NAME, url: APP_URL }],
  creator: SITE_NAME,
  publisher: SITE_NAME,
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
  // canonical задаёт каждая страница сама. Общий здесь наследовали /report,
  // /webapp и вход — и выдавали себя поисковику за копии главной.
  openGraph: {
    type: "website",
    locale: "ru_RU",
    siteName: SITE_NAME,
    title: "Деловой Парк — бизнес-парк в Селятино",
    description: "Офисы, беседки с мангалом, PlayStation 5, кафе и охраняемая стоянка в Селятино.",
    images: [OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: "Деловой Парк — бизнес-парк в Селятино",
    description: "Офисы, беседки с мангалом, PlayStation 5, кафе и охраняемая стоянка в Селятино.",
    images: [OG_IMAGE.url],
  },
  category: "business",
  other: {
    // GEO tags for local SEO (Selyatino, Moscow Oblast)
    "geo.region": "RU-MOS",
    "geo.placename": "Селятино, Московская область",
    "geo.position": `${PARK_LOCATION.lat};${PARK_LOCATION.lon}`,
    ICBM: `${PARK_LOCATION.lat}, ${PARK_LOCATION.lon}`,
    // Yandex Metrika additional hints
    "yandex-tableau-widget": `logo=https://delovoy-park.ru/favicon.ico, color=#09090b`,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html
      lang="ru"
      className={`h-full antialiased ${manrope.variable} ${inter.variable}`}
    >
      <body className="min-h-full flex flex-col">
        <ClientErrorBeacon />
        <ChunkReloadGuard />
        <StagingBanner />
        <SessionProvider>
          {children}
        </SessionProvider>

        {/* Яндекс.Метрика */}
        <Script id="ym-init" strategy="afterInteractive">
          {`
            (function(m,e,t,r,i,k,a){m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};
            m[i].l=1*new Date();
            for (var j = 0; j < document.scripts.length; j++) {if (document.scripts[j].src === r) { return; }}
            k=e.createElement(t),a=e.getElementsByTagName(t)[0],k.async=1,k.src=r,a.parentNode.insertBefore(k,a)})
            (window, document, "script", "https://mc.yandex.ru/metrika/tag.js", "ym");
            ym(${YM_ID}, "init", {
              url: (function() { var u = new URL(window.location.href); ["attachEmail", "token", "callbackUrl", "key"].forEach(function(k) { u.searchParams.delete(k); }); u.pathname = u.pathname.replace(/^\\/(booking|track)\\/[^/]+/, "/$1"); return u.toString(); })(),
              clickmap: false,
              trackLinks: true,
              accurateTrackBounce: true,
              webvisor: false,
              ecommerce: "dataLayer"
            });
          `}
        </Script>
        <noscript>
          <div>
            {/* Yandex Metrika tracking pixel — must be plain <img> inside <noscript>;
                next/image generates JS-driven markup and would not render here. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`https://mc.yandex.ru/watch/${YM_ID}`}
              style={{ position: "absolute", left: "-9999px" }}
              alt=""
            />
          </div>
        </noscript>
      </body>
    </html>
  );
}
