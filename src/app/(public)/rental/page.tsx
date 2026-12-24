import type { Metadata } from "next";
import { after } from "next/server";
import { headers } from "next/headers";
import { getPublicOffices } from "@/modules/rental/service";
import { RentalPageContent } from "@/components/public/rental/rental-page-content";
import { Navbar } from "@landing/components/navbar";
import { Footer } from "@landing/components/footer";
import { deriveSessionKeyFromHeaders, isPrefetchOrBot, recordFunnelStep } from "@/modules/analytics/product-events";
import { PUBLIC_CONTACTS } from "@/lib/public-contacts";
import { JsonLd } from "@/components/seo/json-ld";
import {
  WEEKDAYS,
  breadcrumbJsonLd,
  minPrice,
  openingHoursJsonLd,
  pageMetadata,
  placeJsonLd,
  priceFromJsonLd,
} from "@/lib/seo/site";

// Офисы живут в БД: ISR (revalidate) заставляет Next пререндерить страницу на
// этапе Docker-сборки, где БД нет — билд падает, а после деплоя до 10 минут
// отдавался бы «пустой» список офисов. Возврат к SSR; кэширование — отдельной
// задачей (use cache / build-time data).
export const dynamic = "force-dynamic";

export const metadata: Metadata = pageMetadata({
  title: "Аренда офисов в Селятино от 15 м² — бизнес-парк «Деловой»",
  description:
    "Снять небольшой офис на Киевском шоссе рядом с Апрелевкой и Наро-Фоминском. Помещения с отделкой, интернетом, охраной и парковкой. Каталог свободных офисов с площадью и ценой.",
  path: "/rental",
});

export default async function RentalPage() {
  const headersList = await headers();
  if (!isPrefetchOrBot(headersList)) {
    // First-party воронка (US-1 эпика #583, ADR 2026-09-16).
    after(() => {
      recordFunnelStep({ funnel: "rental", step: "view", sessionKey: deriveSessionKeyFromHeaders(headersList) });
    });
  }

  const offices = await getPublicOffices();
  const available = offices?.filter((office) => office.status === "AVAILABLE") ?? [];

  return (
    <>
      <JsonLd
        graph={[
          breadcrumbJsonLd("Аренда офисов", "/rental"),
          placeJsonLd({
            type: "RealEstateAgent",
            path: "/rental",
            name: "Аренда офисов в бизнес-парке «Деловой»",
            description: "Аренда офисов от 15 м² с отделкой, интернетом, охраной и парковкой в Селятино.",
            image: "/media/IMG_6141-HDR.JPG.webp",
            telephone: PUBLIC_CONTACTS.rental.phone,
            openingHoursSpecification: openingHoursJsonLd("08:00", "20:00", WEEKDAYS),
            ...priceFromJsonLd("Аренда офиса", minPrice(available.map((office) => office.pricePerMonth)), "месяц"),
          }),
        ]}
      />
      <div className="min-h-screen bg-zinc-50">
        <Navbar action={{ href: "#inquiry-form", label: "Оставить заявку" }} />
        <div className="pt-14">
          <header className="bg-white border-b border-zinc-200">
            <div className="max-w-5xl mx-auto px-4 py-8">
              <h1 className="text-3xl font-bold text-zinc-900">Аренда офисов в Селятино</h1>
              <p className="mt-2 max-w-3xl text-zinc-600">
                Бизнес-парк «Деловой» на Киевском шоссе, 30 км от Москвы, рядом с Апрелевкой.
                От небольшого кабинета до целого этажа: отделка, интернет, охрана и парковка.
              </p>
              <a
                href={`tel:${PUBLIC_CONTACTS.rental.phone}`}
                className="mt-3 inline-block py-2 text-blue-600 hover:underline"
              >
                {PUBLIC_CONTACTS.rental.displayPhone}
              </a>
            </div>
          </header>

          <main className="max-w-5xl mx-auto px-4 py-8">
            <RentalPageContent offices={offices} />
          </main>
          <Footer />
        </div>
      </div>
    </>
  );
}
