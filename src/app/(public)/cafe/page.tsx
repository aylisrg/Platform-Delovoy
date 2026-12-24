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
import { PUBLIC_CONTACTS } from "@/lib/public-contacts";
import { JsonLd } from "@/components/seo/json-ld";
import {
  SITE_URL,
  WEEKDAYS,
  breadcrumbJsonLd,
  openingHoursJsonLd,
  pageMetadata,
  placeJsonLd,
} from "@/lib/seo/site";

// Меню живёт в БД: ISR (revalidate) заставляет Next пререндерить страницу на
// этапе Docker-сборки, где БД нет — билд падает, а после деплоя до 10 минут
// отдавалась бы «пустая» витрина. Возврат к SSR; кэширование — отдельной
// задачей (use cache / build-time data).
export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: "Пицца и кофе в Селятино — кафе бизнес-парка «Деловой»",
  description:
    "Кафе в Селятино: пицца, кофе и напитки. Меню с ценами, заказ и оплата онлайн, доставка в офисы бизнес-парка «Деловой» или самовывоз. Промышленная ул., 1.",
  path: "/cafe",
});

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
      <JsonLd
        graph={[
          breadcrumbJsonLd("Кафе", "/cafe"),
          placeJsonLd({
            type: "CafeOrCoffeeShop",
            path: "/cafe",
            name: "Кафе бизнес-парка «Деловой»",
            description: "Кафе в Селятино с доставкой в офисы бизнес-парка.",
            telephone: PUBLIC_CONTACTS.cafe.phone,
            openingHoursSpecification: openingHoursJsonLd("08:00", "20:00", WEEKDAYS),
            hasMenu: {
              "@type": "Menu",
              url: `${SITE_URL}/cafe`,
              hasMenuSection: categories.map((name) => ({ "@type": "MenuSection", name })),
            },
          }),
        ]}
      />
      <div className="min-h-screen bg-zinc-50">
        <Navbar action={{ href: "#cart", label: "Корзина" }} />
        <div className="pt-14">
          <header className="bg-white border-b border-zinc-200">
            <div className="max-w-6xl mx-auto px-4 py-8">
              <h1 className="text-3xl font-bold text-zinc-900">Кафе в Селятино</h1>
              <p className="mt-2 text-zinc-600">
                Меню кафе бизнес-парка «Деловой». Заберите заказ сами или закажите доставку в офис.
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
