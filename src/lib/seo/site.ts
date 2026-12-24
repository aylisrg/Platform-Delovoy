import type { Metadata } from "next";
import { PARK_LOCATION } from "@/lib/park-location";

/**
 * Единый источник SEO-данных публичных страниц: адрес сайта, адрес парка,
 * картинка превью, сборка metadata и JSON-LD.
 *
 * До этого каждая страница держала свою копию, и копии разошлись: все
 * ссылались на несуществующий /og-image.png, поэтому превью ссылок в
 * мессенджерах было пустым.
 */
export const SITE_URL = "https://delovoy-park.ru";
export const SITE_NAME = "Деловой Парк";

/** Рендерится из src/app/opengraph-image.tsx на сборке. */
export const OG_IMAGE = {
  url: "/opengraph-image",
  width: 1200,
  height: 630,
  alt: "Деловой Парк — бизнес-парк в Селятино",
} as const;

export const POSTAL_ADDRESS = {
  "@type": "PostalAddress",
  streetAddress: "Промышленная ул., 1",
  addressLocality: "Селятино",
  addressRegion: "Московская область",
  postalCode: "143345",
  addressCountry: "RU",
} as const;

export const GEO = {
  "@type": "GeoCoordinates",
  latitude: PARK_LOCATION.lat,
  longitude: PARK_LOCATION.lon,
} as const;

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"] as const;
export const ALL_WEEK = [...WEEKDAYS, "Saturday", "Sunday"] as const;

export type FaqItem = { question: string; answer: string };

/** Title пишется целиком, без шаблона «%s | Деловой Парк»: он съедал бы запрос. */
export function pageMetadata({
  title,
  description,
  path,
}: {
  title: string;
  description: string;
  path: `/${string}`;
}): Metadata {
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      locale: "ru_RU",
      siteName: SITE_NAME,
      title,
      description,
      url: path,
      images: [OG_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [OG_IMAGE.url],
    },
  };
}

export function breadcrumbJsonLd(name: string, path: `/${string}`) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Главная", item: SITE_URL },
      { "@type": "ListItem", position: 2, name, item: `${SITE_URL}${path}` },
    ],
  };
}

/** Карточка направления: адрес, координаты и ссылка у всех общие, различается остальное. */
export function placeJsonLd({
  type,
  path,
  image,
  ...rest
}: {
  type: string;
  path: `/${string}`;
  name: string;
  description: string;
  image?: `/${string}`;
  [property: string]: unknown;
}) {
  return {
    "@type": type,
    "@id": `${SITE_URL}${path}`,
    url: `${SITE_URL}${path}`,
    address: POSTAL_ADDRESS,
    geo: GEO,
    ...(image && { image: `${SITE_URL}${image}` }),
    ...rest,
  };
}

/** Каталог из одной услуги с ценой «от». Нет цены — нет и предложения. */
export function priceFromJsonLd(name: string, price: number | null, unitText: string) {
  if (price === null) return {};
  return {
    hasOfferCatalog: {
      "@type": "OfferCatalog",
      name,
      itemListElement: [
        {
          "@type": "Offer",
          itemOffered: { "@type": "Service", name },
          priceSpecification: {
            "@type": "UnitPriceSpecification",
            minPrice: price,
            priceCurrency: "RUB",
            unitText,
          },
        },
      ],
    },
  };
}

export function faqJsonLd(items: readonly FaqItem[]) {
  return {
    "@type": "FAQPage",
    mainEntity: items.map(({ question, answer }) => ({
      "@type": "Question",
      name: question,
      acceptedAnswer: { "@type": "Answer", text: answer },
    })),
  };
}

export function openingHoursJsonLd(
  opens: string,
  closes: string,
  days: readonly string[] = ALL_WEEK,
) {
  return { "@type": "OpeningHoursSpecification", dayOfWeek: days, opens, closes };
}

/** `9` → `"09:00"`; полночь — `"23:59"`, schema.org не понимает `24:00`. */
export function hourToTime(hour: number): string {
  return hour >= 24 ? "23:59" : `${String(hour).padStart(2, "0")}:00`;
}

/** `1100` → `"1 100 ₽"`. */
export function formatRub(value: number): string {
  return `${value.toLocaleString("ru-RU")} ₽`;
}

/** Наименьшая положительная цена. `null` — цен нет, и `Offer` без цены не публикуем. */
export function minPrice(values: readonly unknown[]): number | null {
  const prices = values.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  return prices.length > 0 ? Math.min(...prices) : null;
}
