import type { Metadata } from "next";
import { after } from "next/server";
import { headers } from "next/headers";
import { getMenu, getMenuCategories } from "@/modules/cafe/service";
import { MenuList } from "@/components/public/cafe/menu-list";
import { Navbar } from "@landing/components/navbar";
import { Footer } from "@landing/components/footer";
import { isYooKassaConfigured } from "@/lib/yookassa/client";
import { receiptsEnabled } from "@/lib/yookassa/receipts";
import { auth } from "@/lib/auth";
import { deriveSessionKeyFromHeaders, isPrefetchOrBot, recordFunnelStep } from "@/modules/analytics/product-events";
import { PARK_LOCATION } from "@/lib/park-location";
import { PUBLIC_CONTACTS } from "@/lib/public-contacts";

// Меню живёт в БД: ISR (revalidate) заставляет Next пререндерить страницу на
// этапе Docker-сборки, где БД нет — билд падает, а после деплоя до 10 минут
// отдавалась бы «пустая» витрина. Возврат к SSR; кэширование — отдельной
// задачей (use cache / build-time data).
export const dynamic = "force-dynamic";

const APP_URL = "https://delovoy-park.ru";

const jsonLd = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Главная", item: APP_URL },
        { "@type": "ListItem", position: 2, name: "Кафе", item: `${APP_URL}/cafe` },
      ],
    },
    {
      "@type": "FoodEstablishment",
      "@id": `${APP_URL}/cafe`,
      name: "Кафе Деловой Парк",
      description: "Кафе в бизнес-парке Деловой с доставкой еды прямо в офис. Завтраки, обеды, пицца, напитки.",
      url: `${APP_URL}/cafe`,
      telephone: PUBLIC_CONTACTS.cafe.phone,
      servesCuisine: ["Русская", "Европейская"],
      hasMenu: `${APP_URL}/cafe`,
      address: {
        "@type": "PostalAddress",
        addressLocality: "Селятино",
        addressRegion: "Московская область",
        addressCountry: "RU",
      },
      geo: {
        "@type": "GeoCoordinates",
        latitude: PARK_LOCATION.lat,
        longitude: PARK_LOCATION.lon,
      },
      openingHoursSpecification: [
        {
          "@type": "OpeningHoursSpecification",
          dayOfWeek: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
          opens: "08:00",
          closes: "20:00",
        },
      ],
      potentialAction: {
        "@type": "OrderAction",
        target: `${APP_URL}/cafe`,
        deliveryMethod: "http://purl.org/goodrelations/v1#DeliveryModeOwnFleet",
      },
    },
  ],
};

export const metadata: Metadata = {
  title: "Кафе",
  description:
    "Кафе в бизнес-парке Деловой, Селятино. Завтраки, обеды, пицца, напитки. Доставка прямо в ваш офис. Онлайн-заказ.",
  alternates: {
    canonical: "/cafe",
  },
  openGraph: {
    title: "Кафе — Деловой Парк",
    description: "Завтраки, обеды, пицца, напитки с доставкой в офис. Бизнес-парк Деловой, Селятино.",
    url: "/cafe",
    images: [{ url: "/og-image.png", width: 1200, height: 630 }],
  },
};

export default async function CafePage() {
  const headersList = await headers();
  if (!isPrefetchOrBot(headersList)) {
    // First-party воронка (US-1 эпика #583, ADR 2026-09-16).
    after(() => {
      recordFunnelStep({ funnel: "cafe", step: "view", sessionKey: deriveSessionKeyFromHeaders(headersList) });
    });
  }

  const [items, categories, session] = await Promise.all([
    getMenu(),
    getMenuCategories(),
    auth(),
  ]);
  const paymentsEnabled = isYooKassaConfigured();
  const receiptsRequired = receiptsEnabled();
  // Залогиненный не перепечатывает свою почту: поле приезжает заполненным.
  const defaultEmail = session?.user?.email ?? "";

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <div className="min-h-screen bg-zinc-50">
        <Navbar action={{ href: "#cart", label: "Корзина" }} />
        <div className="pt-14">
          <header className="bg-white border-b border-zinc-200">
            <div className="max-w-6xl mx-auto px-4 py-8">
              <h1 className="text-3xl font-bold text-zinc-900">Кафе</h1>
              <p className="mt-2 text-zinc-600">
                Меню кафе бизнес-парка Деловой. Закажите еду с доставкой в офис.
              </p>
              <a
                href={`tel:${PUBLIC_CONTACTS.cafe.phone}`}
                className="mt-3 inline-block py-2 text-blue-600 hover:underline"
              >
                {PUBLIC_CONTACTS.cafe.displayPhone}
              </a>
            </div>
          </header>

          <main className="max-w-6xl mx-auto px-4 py-8 pb-24 lg:pb-8">
            <MenuList
              items={items}
              categories={categories}
              paymentsEnabled={paymentsEnabled}
              receiptsRequired={receiptsRequired}
              defaultEmail={defaultEmail}
            />
          </main>
          <Footer />
        </div>
      </div>
    </>
  );
}
